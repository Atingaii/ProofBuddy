import React, { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  CalendarClock,
  CheckCircle2,
  FileText,
  History,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldOff,
  X,
} from 'lucide-react';
import type { Language } from '../lib/types';
import {
  INVALID_KNOWLEDGE_REVIEW_RESPONSE_CODE,
  KNOWLEDGE_REVIEW_INTERVAL_MAX_SECONDS,
  KNOWLEDGE_REVIEW_INTERVAL_MIN_SECONDS,
  KNOWLEDGE_REVIEW_INTERVAL_PRESET_DAYS,
  ProjectWorkApiError,
  buildUpdateKnowledgeReviewPolicyPayload,
  classifyKnowledgeReviewPolicyError,
  classifyKnowledgeReviewProposalBucket,
  extractKnowledgeReviewErrorCode,
  formatKnowledgeReviewInterval,
  formatKnowledgeReviewTimestampUtc,
  getKnowledgeReviewPolicy,
  isKnowledgeReviewUnsupportedError,
  knowledgeReviewScopeKey,
  listKnowledgeReviewProposals,
  listKnowledgeReviewSweeps,
  mergePaginatedById,
  updateKnowledgeReviewPolicy,
  validateUpdateKnowledgeReviewPolicyInput,
  type KnowledgeReviewPolicy,
  type KnowledgeReviewPolicyErrorKind,
  type KnowledgeReviewPolicyValidationCode,
  type KnowledgeReviewProposal,
  type KnowledgeReviewProposalBucket,
  type KnowledgeReviewSweep,
  type KnowledgeReviewSweepState,
  type UpdateKnowledgeReviewPolicyInput,
  type UpdateKnowledgeReviewPolicyPayload,
} from '../lib/knowledgeReview';
import {
  describeKnowledgeReviewPolicyError,
  describeKnowledgeReviewPolicyValidation,
  describeKnowledgeReviewProposalBucket,
  describeKnowledgeReviewSweepState,
  formatKnowledgeReviewText,
  knowledgeReviewText,
  type KnowledgeReviewText,
} from '../lib/knowledgeReviewI18n';
import { isProjectArchived, listProjects, type Project } from '../lib/projectWork';
import { cn } from '../lib/utils';
import { Button, Input } from './ui';

export type ScheduledKnowledgeReviewSettingsProps = {
  userId: string;
  language: Language;
};

type PolicyDisplayErrorKind = KnowledgeReviewPolicyErrorKind | 'malformed';

type UncertainPolicyUpdate = {
  payload: UpdateKnowledgeReviewPolicyPayload;
  code: string | null;
  raw: unknown;
};

type SavePolicyNotice = {
  revision: number;
  enabled: boolean;
  nextAt: number;
};

type ProjectScopeState = {
  scopeKey: string;
  policy: KnowledgeReviewPolicy | null;
  policyLoading: boolean;
  policySaving: boolean;
  policyRetryingUncertain: boolean;
  policyErrorKind: PolicyDisplayErrorKind | null;
  policyErrorCode: string | null;
  policyErrorRaw: unknown;
  policyArchivedFromError: boolean;
  policyConflict: boolean;
  policyConflictRefetchFailed: boolean;
  policyConflictRefetchErrorRaw: unknown;
  uncertainPolicyUpdate: UncertainPolicyUpdate | null;
  validationCode: KnowledgeReviewPolicyValidationCode | null;
  saveNotice: SavePolicyNotice | null;
  draftEnabled: boolean;
  draftIntervalText: string;
  draftInitialized: boolean;

  sweeps: KnowledgeReviewSweep[];
  sweepsNextBeforeId: string;
  sweepsLoading: boolean;
  sweepsLoadingMore: boolean;
  sweepsLoadedOnce: boolean;
  sweepsErrorRaw: unknown;
  sweepsErrorUnsupported: boolean;
  sweepsLoadMoreErrorRaw: unknown;

  proposals: KnowledgeReviewProposal[];
  proposalsNextBeforeId: string;
  proposalsLoading: boolean;
  proposalsLoadingMore: boolean;
  proposalsLoadedOnce: boolean;
  proposalsErrorRaw: unknown;
  proposalsErrorUnsupported: boolean;
  proposalsLoadMoreErrorRaw: unknown;
};

const CLEAR_POLICY_ERROR = {
  policyErrorKind: null as PolicyDisplayErrorKind | null,
  policyErrorCode: null as string | null,
  policyErrorRaw: null as unknown,
};

const CLEAR_POLICY_CONFLICT = {
  policyConflict: false,
  policyConflictRefetchFailed: false,
  policyConflictRefetchErrorRaw: null as unknown,
};

function createEmptyProjectScopeState(scopeKey: string): ProjectScopeState {
  return {
    scopeKey,
    policy: null,
    policyLoading: false,
    policySaving: false,
    policyRetryingUncertain: false,
    ...CLEAR_POLICY_ERROR,
    policyArchivedFromError: false,
    ...CLEAR_POLICY_CONFLICT,
    uncertainPolicyUpdate: null,
    validationCode: null,
    saveNotice: null,
    draftEnabled: false,
    draftIntervalText: '',
    draftInitialized: false,
    sweeps: [],
    sweepsNextBeforeId: '',
    sweepsLoading: false,
    sweepsLoadingMore: false,
    sweepsLoadedOnce: false,
    sweepsErrorRaw: null,
    sweepsErrorUnsupported: false,
    sweepsLoadMoreErrorRaw: null,
    proposals: [],
    proposalsNextBeforeId: '',
    proposalsLoading: false,
    proposalsLoadingMore: false,
    proposalsLoadedOnce: false,
    proposalsErrorRaw: null,
    proposalsErrorUnsupported: false,
    proposalsLoadMoreErrorRaw: null,
  };
}

const INITIAL_PROJECT_SCOPE_STATE = createEmptyProjectScopeState('');

type ProjectScopeAction =
  | { type: 'reset_scope'; scopeKey: string }
  | { type: 'policy_load_started'; scopeKey: string; conflictReload: boolean }
  | { type: 'policy_load_succeeded'; scopeKey: string; policy: KnowledgeReviewPolicy }
  | {
      type: 'policy_load_failed';
      scopeKey: string;
      conflictReload: boolean;
      kind: PolicyDisplayErrorKind;
      code: string | null;
      raw: unknown;
    }
  | { type: 'policy_draft_enabled'; scopeKey: string; enabled: boolean }
  | { type: 'policy_draft_interval'; scopeKey: string; intervalText: string }
  | { type: 'policy_draft_reset'; scopeKey: string }
  | { type: 'policy_validation_failed'; scopeKey: string; validationCode: KnowledgeReviewPolicyValidationCode }
  | { type: 'policy_save_started'; scopeKey: string; isUncertainRetry: boolean }
  | { type: 'policy_save_succeeded'; scopeKey: string; policy: KnowledgeReviewPolicy }
  | { type: 'policy_save_conflict'; scopeKey: string }
  | { type: 'policy_save_archived'; scopeKey: string }
  | { type: 'policy_save_uncertain'; scopeKey: string; payload: UpdateKnowledgeReviewPolicyPayload; code: string | null; raw: unknown }
  | { type: 'policy_save_failed'; scopeKey: string; kind: PolicyDisplayErrorKind; code: string | null; raw: unknown }
  | { type: 'dismiss_save_notice'; scopeKey: string }
  | { type: 'sweeps_load_started'; scopeKey: string; append: boolean }
  | { type: 'sweeps_load_succeeded'; scopeKey: string; append: boolean; sweeps: KnowledgeReviewSweep[]; nextBeforeId: string }
  | { type: 'sweeps_load_failed'; scopeKey: string; append: boolean; raw: unknown; unsupported: boolean }
  | { type: 'proposals_load_started'; scopeKey: string; append: boolean }
  | { type: 'proposals_load_succeeded'; scopeKey: string; append: boolean; proposals: KnowledgeReviewProposal[]; nextBeforeId: string }
  | { type: 'proposals_load_failed'; scopeKey: string; append: boolean; raw: unknown; unsupported: boolean };

function projectScopeReducer(state: ProjectScopeState, action: ProjectScopeAction): ProjectScopeState {
  if (action.type === 'reset_scope') return createEmptyProjectScopeState(action.scopeKey);
  if (state.scopeKey !== action.scopeKey) return state;

  switch (action.type) {
    case 'policy_load_started':
      return {
        ...state,
        policyLoading: true,
        validationCode: null,
        saveNotice: null,
        ...(action.conflictReload
          ? { policyConflictRefetchFailed: false, policyConflictRefetchErrorRaw: null }
          : CLEAR_POLICY_ERROR),
      };

    case 'policy_load_succeeded':
      return {
        ...state,
        policy: action.policy,
        policyLoading: false,
        policySaving: false,
        policyRetryingUncertain: false,
        ...CLEAR_POLICY_ERROR,
        ...CLEAR_POLICY_CONFLICT,
        uncertainPolicyUpdate: null,
        validationCode: null,
        draftEnabled: action.policy.enabled,
        draftIntervalText: String(action.policy.intervalSeconds),
        draftInitialized: true,
      };

    case 'policy_load_failed':
      if (action.conflictReload) {
        if (action.kind === 'unsupported' || action.kind === 'not_found') {
          return {
            ...state,
            policy: null,
            policyLoading: false,
            ...CLEAR_POLICY_CONFLICT,
            policyErrorKind: action.kind,
            policyErrorCode: action.code,
            policyErrorRaw: action.raw,
          };
        }
        return {
          ...state,
          policyLoading: false,
          policyConflict: true,
          policyConflictRefetchFailed: true,
          policyConflictRefetchErrorRaw: action.raw,
        };
      }
      return {
        ...state,
        policy: null,
        draftInitialized: false,
        policyLoading: false,
        policyErrorKind: action.kind,
        policyErrorCode: action.code,
        policyErrorRaw: action.raw,
        ...CLEAR_POLICY_CONFLICT,
        ...(action.kind === 'malformed' || action.kind === 'unsupported' || action.kind === 'not_found'
          ? { uncertainPolicyUpdate: null }
          : {}),
      };

    case 'policy_draft_enabled':
      return {
        ...state,
        draftEnabled: action.enabled,
        validationCode: null,
        saveNotice: null,
        ...(state.policyErrorKind === 'rejected' ? CLEAR_POLICY_ERROR : {}),
      };

    case 'policy_draft_interval':
      return {
        ...state,
        draftIntervalText: action.intervalText,
        validationCode: null,
        saveNotice: null,
        ...(state.policyErrorKind === 'rejected' ? CLEAR_POLICY_ERROR : {}),
      };

    case 'policy_draft_reset':
      if (!state.policy) return state;
      return {
        ...state,
        draftEnabled: state.policy.enabled,
        draftIntervalText: String(state.policy.intervalSeconds),
        draftInitialized: true,
        validationCode: null,
        saveNotice: null,
        ...(state.policyErrorKind === 'rejected' ? CLEAR_POLICY_ERROR : {}),
      };

    case 'policy_validation_failed':
      return { ...state, validationCode: action.validationCode, saveNotice: null };

    case 'policy_save_started':
      return {
        ...state,
        policySaving: true,
        policyRetryingUncertain: action.isUncertainRetry,
        validationCode: null,
        saveNotice: null,
        ...CLEAR_POLICY_ERROR,
      };

    case 'policy_save_succeeded':
      return {
        ...state,
        policy: action.policy,
        policySaving: false,
        policyRetryingUncertain: false,
        ...CLEAR_POLICY_ERROR,
        ...CLEAR_POLICY_CONFLICT,
        uncertainPolicyUpdate: null,
        validationCode: null,
        saveNotice: {
          revision: action.policy.revision,
          enabled: action.policy.enabled,
          nextAt: action.policy.nextAt,
        },
        draftEnabled: action.policy.enabled,
        draftIntervalText: String(action.policy.intervalSeconds),
        draftInitialized: true,
      };

    case 'policy_save_conflict':
      // Preserve user's unsaved form values verbatim until explicit Reload.
      return {
        ...state,
        policySaving: false,
        policyRetryingUncertain: false,
        policyConflict: true,
        policyConflictRefetchFailed: false,
        policyConflictRefetchErrorRaw: null,
        uncertainPolicyUpdate: null,
        ...CLEAR_POLICY_ERROR,
        saveNotice: null,
      };

    case 'policy_save_archived':
      return {
        ...state,
        policySaving: false,
        policyRetryingUncertain: false,
        policyArchivedFromError: true,
        ...CLEAR_POLICY_CONFLICT,
        ...CLEAR_POLICY_ERROR,
        uncertainPolicyUpdate: null,
        saveNotice: null,
      };

    case 'policy_save_uncertain':
      return {
        ...state,
        policySaving: false,
        policyRetryingUncertain: false,
        ...CLEAR_POLICY_CONFLICT,
        ...CLEAR_POLICY_ERROR,
        saveNotice: null,
        uncertainPolicyUpdate: { payload: action.payload, code: action.code, raw: action.raw },
      };

    case 'policy_save_failed':
      return {
        ...state,
        policySaving: false,
        policyRetryingUncertain: false,
        policyErrorKind: action.kind,
        policyErrorCode: action.code,
        policyErrorRaw: action.raw,
        uncertainPolicyUpdate: null,
        saveNotice: null,
      };

    case 'dismiss_save_notice':
      return { ...state, saveNotice: null };

    case 'sweeps_load_started':
      return action.append
        ? { ...state, sweepsLoadingMore: true, sweepsLoadMoreErrorRaw: null }
        : {
            ...state,
            sweepsLoading: true,
            sweepsLoadingMore: false,
            sweepsErrorRaw: null,
            sweepsErrorUnsupported: false,
            sweepsLoadMoreErrorRaw: null,
          };

    case 'sweeps_load_succeeded':
      return {
        ...state,
        sweeps: action.append ? mergePaginatedById(state.sweeps, action.sweeps) : action.sweeps,
        sweepsNextBeforeId: action.nextBeforeId,
        sweepsLoading: false,
        sweepsLoadingMore: false,
        sweepsLoadedOnce: true,
        sweepsErrorRaw: null,
        sweepsErrorUnsupported: false,
        sweepsLoadMoreErrorRaw: null,
      };

    case 'sweeps_load_failed':
      return action.append
        ? { ...state, sweepsLoadingMore: false, sweepsLoadMoreErrorRaw: action.raw }
        : { ...state, sweepsLoading: false, sweepsErrorRaw: action.raw, sweepsErrorUnsupported: action.unsupported };

    case 'proposals_load_started':
      return action.append
        ? { ...state, proposalsLoadingMore: true, proposalsLoadMoreErrorRaw: null }
        : {
            ...state,
            proposalsLoading: true,
            proposalsLoadingMore: false,
            proposalsErrorRaw: null,
            proposalsErrorUnsupported: false,
            proposalsLoadMoreErrorRaw: null,
          };

    case 'proposals_load_succeeded':
      return {
        ...state,
        proposals: action.append ? mergePaginatedById(state.proposals, action.proposals) : action.proposals,
        proposalsNextBeforeId: action.nextBeforeId,
        proposalsLoading: false,
        proposalsLoadingMore: false,
        proposalsLoadedOnce: true,
        proposalsErrorRaw: null,
        proposalsErrorUnsupported: false,
        proposalsLoadMoreErrorRaw: null,
      };

    case 'proposals_load_failed':
      return action.append
        ? { ...state, proposalsLoadingMore: false, proposalsLoadMoreErrorRaw: action.raw }
        : { ...state, proposalsLoading: false, proposalsErrorRaw: action.raw, proposalsErrorUnsupported: action.unsupported };

    default:
      return state;
  }
}

function parseStrictWholeNumber(raw: string): number {
  const trimmed = raw.trim();
  return /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
}

function describeProjectsLoadError(err: unknown, copy: KnowledgeReviewText): string {
  if (err instanceof ProjectWorkApiError) {
    if (err.status === 401) return copy.errors.UNAUTHORIZED;
    if (err.status === 0) return copy.errors.NETWORK_ERROR;
    if (err.status >= 500) return copy.errors.STORE_ERROR;
    return err.message.trim() || copy.errors.UNKNOWN_ERROR;
  }
  return describeKnowledgeReviewPolicyError(err, copy);
}

function sweepStateBadgeClass(state: KnowledgeReviewSweepState): string {
  if (state === 'scanning') return 'border-primary/30 bg-primary/10 text-primary';
  if (state === 'completed') return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300';
  return 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300';
}

function proposalBucketBadgeClass(bucket: KnowledgeReviewProposalBucket): string {
  if (bucket === 'pending_current') return 'border-primary/30 bg-primary/10 text-primary';
  if (bucket === 'pending_stale') return 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300';
  if (bucket === 'approved') return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300';
  return 'border-border bg-muted text-muted-foreground';
}

function SweepReceiptsCard({
  sweeps,
  nextBeforeId,
  loading,
  loadingMore,
  loadedOnce,
  errorRaw,
  errorUnsupported,
  loadMoreErrorRaw,
  language,
  copy,
  onRetry,
  onLoadMore,
}: {
  sweeps: KnowledgeReviewSweep[];
  nextBeforeId: string;
  loading: boolean;
  loadingMore: boolean;
  loadedOnce: boolean;
  errorRaw: unknown;
  errorUnsupported: boolean;
  loadMoreErrorRaw: unknown;
  language: Language;
  copy: KnowledgeReviewText;
  onRetry: () => void;
  onLoadMore: () => void;
}) {
  return (
    <div data-testid="kr-sweeps-section" className="min-w-0 space-y-2.5 rounded-md border border-border bg-background/70 p-2.5">
      <div className="min-w-0 space-y-0.5">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <History className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <h5 className="min-w-0 break-words text-xs font-semibold text-foreground">{copy.sweepsHeading}</h5>
          </div>
          {loading && <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-muted-foreground" />}
        </div>
        <p className="min-w-0 break-words text-[11px] leading-relaxed text-muted-foreground">{copy.sweepsSubtitle}</p>
      </div>

      {errorRaw !== null ? (
        <div role="alert" data-testid="kr-sweeps-error" className="min-w-0 space-y-2 rounded-md border border-destructive/30 bg-destructive/10 p-2 text-xs text-destructive">
          <div className="flex min-w-0 items-start gap-1.5">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 break-words">{describeKnowledgeReviewPolicyError(errorRaw, copy)}</span>
          </div>
          {!errorUnsupported && (
            <Button type="button" size="sm" variant="secondary" className="h-7 px-2.5 text-xs" disabled={loading} onClick={onRetry}>
              {copy.retry}
            </Button>
          )}
        </div>
      ) : loading && !loadedOnce ? (
        <p role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
          <span>{copy.loading}</span>
        </p>
      ) : sweeps.length === 0 ? (
        <div data-testid="kr-sweeps-empty" className="min-w-0 space-y-0.5 rounded-md border border-border/60 bg-muted/20 p-2 text-xs">
          <div className="font-medium text-foreground">{copy.emptySweepsTitle}</div>
          <p className="break-words text-[11px] leading-relaxed text-muted-foreground">{copy.emptySweepsDescription}</p>
        </div>
      ) : (
        <div className="min-w-0 space-y-2">
          {sweeps.map((sweep) => (
            <div key={sweep.id} data-testid={`kr-sweep-item-${sweep.id}`} data-sweep-state={sweep.state}
              className="min-w-0 space-y-1.5 rounded-md border border-border/70 bg-muted/20 p-2 text-[11px]">
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <span className={cn('inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-medium leading-tight', sweepStateBadgeClass(sweep.state))}>
                    {describeKnowledgeReviewSweepState(sweep.state, copy)}
                  </span>
                  <span className="rounded border border-border bg-background/70 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                    {copy.sweepPolicyRevisionLabel} {formatKnowledgeReviewText(copy.policyRevisionValue, { revision: sweep.policyRevision })}
                  </span>
                </div>
                <span className="min-w-0 break-words font-medium text-foreground">
                  {formatKnowledgeReviewText(copy.sweepCountsSummary, { scanned: sweep.scanned, created: sweep.created })}
                </span>
              </div>
              <div className="grid min-w-0 grid-cols-1 gap-x-3 gap-y-1 sm:grid-cols-2">
                <div className="min-w-0">
                  <span className="text-muted-foreground">{copy.sweepScheduledAtLabel}: </span>
                  <span className="font-mono text-foreground break-words">{formatKnowledgeReviewTimestampUtc(sweep.scheduledAt, language)}</span>
                </div>
                <div className="min-w-0">
                  <span className="text-muted-foreground">{copy.sweepStartedAtLabel}: </span>
                  <span className="font-mono text-foreground break-words">{formatKnowledgeReviewTimestampUtc(sweep.startedAt, language)}</span>
                </div>
                <div className="min-w-0">
                  <span className="text-muted-foreground">{copy.sweepFinishedAtLabel}: </span>
                  <span className="font-mono text-foreground break-words">
                    {sweep.finishedAt > 0 ? formatKnowledgeReviewTimestampUtc(sweep.finishedAt, language) : copy.sweepInProgressValue}
                  </span>
                </div>
                <div className="min-w-0">
                  <span className="text-muted-foreground">{copy.sweepIdLabel}: </span>
                  <code className="font-mono text-foreground break-all">{sweep.id}</code>
                </div>
              </div>
            </div>
          ))}

          {loadMoreErrorRaw !== null && (
            <div role="alert" className="flex min-w-0 items-start gap-1.5 rounded-md border border-destructive/30 bg-destructive/10 px-2 py-1.5 text-[11px] text-destructive">
              <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
              <span className="min-w-0 break-words">{describeKnowledgeReviewPolicyError(loadMoreErrorRaw, copy)}</span>
            </div>
          )}

          {nextBeforeId !== '' && (
            <Button type="button" size="sm" variant="secondary" className="h-7 gap-1 px-2.5 text-xs"
              onClick={onLoadMore} disabled={loadingMore || loading} data-testid="kr-sweeps-load-more">
              {loadingMore && <Loader2 className="h-3 w-3 shrink-0 animate-spin" />}
              <span>{loadingMore ? copy.loadingMore : copy.loadMoreSweeps}</span>
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function ProposalHistoryCard({
  proposals,
  nextBeforeId,
  loading,
  loadingMore,
  loadedOnce,
  errorRaw,
  errorUnsupported,
  loadMoreErrorRaw,
  language,
  copy,
  onRetry,
  onLoadMore,
}: {
  proposals: KnowledgeReviewProposal[];
  nextBeforeId: string;
  loading: boolean;
  loadingMore: boolean;
  loadedOnce: boolean;
  errorRaw: unknown;
  errorUnsupported: boolean;
  loadMoreErrorRaw: unknown;
  language: Language;
  copy: KnowledgeReviewText;
  onRetry: () => void;
  onLoadMore: () => void;
}) {
  return (
    <div data-testid="kr-proposals-section" className="min-w-0 space-y-2.5 rounded-md border border-border bg-background/70 p-2.5">
      <div className="min-w-0 space-y-0.5">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <h5 className="min-w-0 break-words text-xs font-semibold text-foreground">{copy.proposalsHeading}</h5>
          </div>
          {loading && <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-muted-foreground" />}
        </div>
        <p className="min-w-0 break-words text-[11px] leading-relaxed text-muted-foreground">{copy.proposalsSubtitle}</p>
      </div>

      {errorRaw !== null ? (
        <div role="alert" data-testid="kr-proposals-error" className="min-w-0 space-y-2 rounded-md border border-destructive/30 bg-destructive/10 p-2 text-xs text-destructive">
          <div className="flex min-w-0 items-start gap-1.5">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 break-words">{describeKnowledgeReviewPolicyError(errorRaw, copy)}</span>
          </div>
          {!errorUnsupported && (
            <Button type="button" size="sm" variant="secondary" className="h-7 px-2.5 text-xs" disabled={loading} onClick={onRetry}>
              {copy.retry}
            </Button>
          )}
        </div>
      ) : loading && !loadedOnce ? (
        <p role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
          <span>{copy.loading}</span>
        </p>
      ) : proposals.length === 0 ? (
        <div data-testid="kr-proposals-empty" className="min-w-0 space-y-0.5 rounded-md border border-border/60 bg-muted/20 p-2 text-xs">
          <div className="font-medium text-foreground">{copy.emptyProposalsTitle}</div>
          <p className="break-words text-[11px] leading-relaxed text-muted-foreground">{copy.emptyProposalsDescription}</p>
        </div>
      ) : (
        <div className="min-w-0 space-y-2">
          {proposals.map((proposal) => {
            const bucket = classifyKnowledgeReviewProposalBucket(proposal);
            const displayTitle = proposal.entryTitle.trim() || proposal.entryId;
            const decided = proposal.state === 'approved' || proposal.state === 'rejected';
            return (
              <div key={proposal.id} data-testid={`kr-proposal-item-${proposal.id}`} data-proposal-bucket={bucket}
                className="min-w-0 space-y-1.5 rounded-md border border-border/70 bg-muted/20 p-2 text-[11px]">
                <div className="flex min-w-0 flex-wrap items-start justify-between gap-1.5">
                  <span className="min-w-0 flex-1 break-words text-xs font-medium text-foreground">{displayTitle}</span>
                  <span className={cn('inline-flex shrink-0 items-center rounded border px-1.5 py-0.5 text-[10px] font-medium leading-tight', proposalBucketBadgeClass(bucket))}>
                    {describeKnowledgeReviewProposalBucket(bucket, copy)}
                  </span>
                </div>
                <div className="grid min-w-0 grid-cols-1 gap-x-3 gap-y-1 sm:grid-cols-2">
                  <div className="min-w-0">
                    <span className="text-muted-foreground">{copy.entryLabel}: </span>
                    <code className="font-mono text-foreground break-all">{proposal.entryId}</code>{' '}
                    <span className="font-mono text-muted-foreground">{formatKnowledgeReviewText(copy.versionTag, { version: proposal.baseVersion })}</span>
                  </div>
                  <div className="min-w-0">
                    <span className="text-muted-foreground">{copy.requirementLabel}: </span>
                    <code className="font-mono text-foreground break-all">{proposal.requirementId}</code>{' '}
                    <span className="font-mono text-muted-foreground">
                      {formatKnowledgeReviewText(copy.revisionTransition, { sourceVersion: proposal.sourceVersion, targetVersion: proposal.targetVersion })}
                    </span>
                  </div>
                  <div className="min-w-0">
                    <span className="text-muted-foreground">{copy.sweepLabel}: </span>
                    <code className="font-mono text-foreground break-all">{proposal.sweepId}</code>
                  </div>
                  <div className="min-w-0">
                    <span className="text-muted-foreground">{copy.createdAtLabel}: </span>
                    <span className="font-mono text-foreground break-words">{formatKnowledgeReviewTimestampUtc(proposal.createdAt, language)}</span>
                  </div>
                  {decided && proposal.state === 'approved' && (
                    <div className="min-w-0">
                      <span className="text-muted-foreground">{copy.appliedVersionLabel}: </span>
                      <span className="font-mono font-medium text-emerald-700 dark:text-emerald-300">
                        {formatKnowledgeReviewText(copy.versionTag, { version: proposal.appliedVersion })}
                      </span>
                    </div>
                  )}
                  {decided && proposal.decidedAt > 0 && (
                    <div className="min-w-0">
                      <span className="text-muted-foreground">{copy.decidedAtLabel}: </span>
                      <span className="font-mono text-foreground break-words">{formatKnowledgeReviewTimestampUtc(proposal.decidedAt, language)}</span>
                    </div>
                  )}
                </div>
              </div>
            );
          })}

          {loadMoreErrorRaw !== null && (
            <div role="alert" className="flex min-w-0 items-start gap-1.5 rounded-md border border-destructive/30 bg-destructive/10 px-2 py-1.5 text-[11px] text-destructive">
              <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
              <span className="min-w-0 break-words">{describeKnowledgeReviewPolicyError(loadMoreErrorRaw, copy)}</span>
            </div>
          )}

          {nextBeforeId !== '' && (
            <Button type="button" size="sm" variant="secondary" className="h-7 gap-1 px-2.5 text-xs"
              onClick={onLoadMore} disabled={loadingMore || loading} data-testid="kr-proposals-load-more">
              {loadingMore && <Loader2 className="h-3 w-3 shrink-0 animate-spin" />}
              <span>{loadingMore ? copy.loadingMore : copy.loadMoreProposals}</span>
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

export function ScheduledKnowledgeReviewSettings({ userId, language }: ScheduledKnowledgeReviewSettingsProps) {
  const copy = knowledgeReviewText[language];

  const [projectsUserId, setProjectsUserId] = useState('');
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectsNextBeforeId, setProjectsNextBeforeId] = useState('');
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [projectsLoadingMore, setProjectsLoadingMore] = useState(false);
  const [projectsErrorRaw, setProjectsErrorRaw] = useState<unknown>(null);
  const [projectsLoadMoreErrorRaw, setProjectsLoadMoreErrorRaw] = useState<unknown>(null);
  const [selectedProjectId, setSelectedProjectId] = useState('');

  const [projectState, dispatch] = useReducer(projectScopeReducer, INITIAL_PROJECT_SCOPE_STATE);

  const mountedRef = useRef(true);
  const currentUserIdRef = useRef(userId);
  currentUserIdRef.current = userId;
  const currentProjectIdRef = useRef('');
  const currentScopeKeyRef = useRef('');

  const projectsGenRef = useRef(0);
  const projectsAbortRef = useRef<AbortController | null>(null);
  const projectsMoreAbortRef = useRef<AbortController | null>(null);

  const policyGenRef = useRef(0);
  const policyAbortRef = useRef<AbortController | null>(null);
  const sweepsGenRef = useRef(0);
  const sweepsAbortRef = useRef<AbortController | null>(null);
  const proposalsGenRef = useRef(0);
  const proposalsAbortRef = useRef<AbortController | null>(null);

  const abortProjectRequests = useCallback(() => {
    policyGenRef.current += 1;
    sweepsGenRef.current += 1;
    proposalsGenRef.current += 1;
    policyAbortRef.current?.abort();
    policyAbortRef.current = null;
    sweepsAbortRef.current?.abort();
    sweepsAbortRef.current = null;
    proposalsAbortRef.current?.abort();
    proposalsAbortRef.current = null;
  }, []);

  const abortAllRequests = useCallback(() => {
    projectsGenRef.current += 1;
    projectsAbortRef.current?.abort();
    projectsAbortRef.current = null;
    projectsMoreAbortRef.current?.abort();
    projectsMoreAbortRef.current = null;
    abortProjectRequests();
  }, [abortProjectRequests]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortAllRequests();
    };
  }, [abortAllRequests]);

  const isCurrentCall = useCallback(
    (
      genRef: React.MutableRefObject<number>,
      gen: number,
      targetUserId: string,
      targetProjectId: string,
      signal: AbortSignal,
    ): boolean =>
      mountedRef.current &&
      !signal.aborted &&
      genRef.current === gen &&
      currentUserIdRef.current === targetUserId &&
      currentProjectIdRef.current === targetProjectId,
    [],
  );

  const loadPolicy = useCallback(
    async (targetUserId: string, targetProjectId: string, options: { conflictReload?: boolean } = {}) => {
      const scopeKey = knowledgeReviewScopeKey(targetUserId, targetProjectId);
      const conflictReload = Boolean(options.conflictReload);
      policyAbortRef.current?.abort();
      const controller = new AbortController();
      policyAbortRef.current = controller;
      const gen = ++policyGenRef.current;

      dispatch({ type: 'policy_load_started', scopeKey, conflictReload });

      try {
        const policy = await getKnowledgeReviewPolicy(targetProjectId, controller.signal);
        if (!isCurrentCall(policyGenRef, gen, targetUserId, targetProjectId, controller.signal)) return;
        dispatch({ type: 'policy_load_succeeded', scopeKey, policy });
      } catch (err) {
        if (!isCurrentCall(policyGenRef, gen, targetUserId, targetProjectId, controller.signal)) return;
        const code = extractKnowledgeReviewErrorCode(err) ?? null;
        const kind: PolicyDisplayErrorKind =
          code === INVALID_KNOWLEDGE_REVIEW_RESPONSE_CODE ? 'malformed' : classifyKnowledgeReviewPolicyError(err);
        dispatch({ type: 'policy_load_failed', scopeKey, conflictReload, kind, code, raw: err });
      }
    },
    [isCurrentCall],
  );

  const loadSweeps = useCallback(
    async (targetUserId: string, targetProjectId: string, beforeId?: string) => {
      const scopeKey = knowledgeReviewScopeKey(targetUserId, targetProjectId);
      const append = Boolean(beforeId && beforeId.trim());
      sweepsAbortRef.current?.abort();
      const controller = new AbortController();
      sweepsAbortRef.current = controller;
      const gen = ++sweepsGenRef.current;

      dispatch({ type: 'sweeps_load_started', scopeKey, append });

      try {
        const page = await listKnowledgeReviewSweeps(targetProjectId, beforeId, controller.signal);
        if (!isCurrentCall(sweepsGenRef, gen, targetUserId, targetProjectId, controller.signal)) return;
        dispatch({ type: 'sweeps_load_succeeded', scopeKey, append, sweeps: page.sweeps, nextBeforeId: page.nextBeforeId });
      } catch (err) {
        if (!isCurrentCall(sweepsGenRef, gen, targetUserId, targetProjectId, controller.signal)) return;
        dispatch({
          type: 'sweeps_load_failed',
          scopeKey,
          append,
          raw: err,
          unsupported: isKnowledgeReviewUnsupportedError(err),
        });
      }
    },
    [isCurrentCall],
  );

  const loadProposals = useCallback(
    async (targetUserId: string, targetProjectId: string, beforeId?: string) => {
      const scopeKey = knowledgeReviewScopeKey(targetUserId, targetProjectId);
      const append = Boolean(beforeId && beforeId.trim());
      proposalsAbortRef.current?.abort();
      const controller = new AbortController();
      proposalsAbortRef.current = controller;
      const gen = ++proposalsGenRef.current;

      dispatch({ type: 'proposals_load_started', scopeKey, append });

      try {
        const page = await listKnowledgeReviewProposals(targetProjectId, beforeId, controller.signal);
        if (!isCurrentCall(proposalsGenRef, gen, targetUserId, targetProjectId, controller.signal)) return;
        dispatch({
          type: 'proposals_load_succeeded',
          scopeKey,
          append,
          proposals: page.proposals,
          nextBeforeId: page.nextBeforeId,
        });
      } catch (err) {
        if (!isCurrentCall(proposalsGenRef, gen, targetUserId, targetProjectId, controller.signal)) return;
        dispatch({
          type: 'proposals_load_failed',
          scopeKey,
          append,
          raw: err,
          unsupported: isKnowledgeReviewUnsupportedError(err),
        });
      }
    },
    [isCurrentCall],
  );

  const loadProjectScope = useCallback(
    (targetUserId: string, targetProjectId: string) => {
      abortProjectRequests();
      currentProjectIdRef.current = targetProjectId;
      const scopeKey = targetProjectId ? knowledgeReviewScopeKey(targetUserId, targetProjectId) : '';
      currentScopeKeyRef.current = scopeKey;
      dispatch({ type: 'reset_scope', scopeKey });
      if (!targetProjectId) return;
      void loadPolicy(targetUserId, targetProjectId);
      void loadSweeps(targetUserId, targetProjectId);
      void loadProposals(targetUserId, targetProjectId);
    },
    [abortProjectRequests, loadPolicy, loadSweeps, loadProposals],
  );

  const loadProjects = useCallback(
    async (targetUserId: string) => {
      projectsAbortRef.current?.abort();
      projectsMoreAbortRef.current?.abort();
      projectsMoreAbortRef.current = null;
      const controller = new AbortController();
      projectsAbortRef.current = controller;
      const gen = ++projectsGenRef.current;

      setProjectsLoading(true);
      setProjectsLoadingMore(false);
      setProjectsErrorRaw(null);
      setProjectsLoadMoreErrorRaw(null);

      try {
        const page = await listProjects(undefined, controller.signal);
        if (!mountedRef.current || controller.signal.aborted || projectsGenRef.current !== gen || currentUserIdRef.current !== targetUserId) {
          return;
        }
        setProjects(page.projects);
        setProjectsNextBeforeId(page.nextBeforeId);
        setProjectsUserId(targetUserId);
        setProjectsLoading(false);
        setProjectsErrorRaw(null);

        const existingId = currentProjectIdRef.current;
        const stillExists = existingId && page.projects.some((item) => item.id === existingId);
        const nextProjectId = stillExists ? existingId : (page.projects[0]?.id ?? '');
        const nextScopeKey = nextProjectId ? knowledgeReviewScopeKey(targetUserId, nextProjectId) : '';
        if (nextProjectId !== existingId || currentScopeKeyRef.current !== nextScopeKey) {
          setSelectedProjectId(nextProjectId);
          loadProjectScope(targetUserId, nextProjectId);
        } else if (!nextProjectId) {
          setSelectedProjectId('');
          loadProjectScope(targetUserId, '');
        }
      } catch (err) {
        if (!mountedRef.current || controller.signal.aborted || projectsGenRef.current !== gen || currentUserIdRef.current !== targetUserId) {
          return;
        }
        setProjectsLoading(false);
        setProjectsUserId(targetUserId);
        setProjectsErrorRaw(err);
      }
    },
    [loadProjectScope],
  );

  const loadProjectsRef = useRef(loadProjects);
  loadProjectsRef.current = loadProjects;
  const abortAllRef = useRef(abortAllRequests);
  abortAllRef.current = abortAllRequests;

  useEffect(() => {
    abortAllRef.current();
    currentProjectIdRef.current = '';
    currentScopeKeyRef.current = '';
    setProjectsUserId('');
    setProjects([]);
    setProjectsNextBeforeId('');
    setProjectsErrorRaw(null);
    setProjectsLoadMoreErrorRaw(null);
    setSelectedProjectId('');
    dispatch({ type: 'reset_scope', scopeKey: '' });
    void loadProjectsRef.current(userId);
    return () => {
      abortAllRef.current();
    };
  }, [userId]);

  // Render-frame scoping: NEVER flash cross-user or cross-project data for even a single render frame.
  const isUserScopeCurrent = projectsUserId === userId;
  const visibleProjects = isUserScopeCurrent ? projects : [];
  const visibleProjectsLoading = !isUserScopeCurrent || projectsLoading;
  const visibleProjectsLoadingMore = isUserScopeCurrent ? projectsLoadingMore : false;
  const visibleProjectsErrorRaw = isUserScopeCurrent ? projectsErrorRaw : null;
  const visibleProjectsLoadMoreErrorRaw = isUserScopeCurrent ? projectsLoadMoreErrorRaw : null;
  const activeProjectId = isUserScopeCurrent ? selectedProjectId : '';
  const visibleProjectsNextBeforeId = isUserScopeCurrent ? projectsNextBeforeId : '';
  const selectedProject = activeProjectId ? (visibleProjects.find((item) => item.id === activeProjectId) ?? null) : null;
  const expectedScopeKey = activeProjectId ? knowledgeReviewScopeKey(userId, activeProjectId) : '';
  const isProjectScopeCurrent = isUserScopeCurrent && expectedScopeKey !== '' && projectState.scopeKey === expectedScopeKey;
  const view = isProjectScopeCurrent ? projectState : INITIAL_PROJECT_SCOPE_STATE;
  const isArchived = isProjectArchived(selectedProject) || view.policyArchivedFromError;

  const handleSelectProject = (nextProjectId: string) => {
    if (nextProjectId === activeProjectId) return;
    setSelectedProjectId(nextProjectId);
    loadProjectScope(userId, nextProjectId);
  };

  const handleLoadMoreProjects = async () => {
    if (!isUserScopeCurrent || projectsLoading || projectsLoadingMore || !visibleProjectsNextBeforeId) return;
    const targetUserId = userId;
    const cursor = visibleProjectsNextBeforeId;
    projectsMoreAbortRef.current?.abort();
    const controller = new AbortController();
    projectsMoreAbortRef.current = controller;
    const gen = projectsGenRef.current;

    setProjectsLoadingMore(true);
    setProjectsLoadMoreErrorRaw(null);
    try {
      const page = await listProjects(cursor, controller.signal);
      if (!mountedRef.current || controller.signal.aborted || projectsGenRef.current !== gen || currentUserIdRef.current !== targetUserId) {
        return;
      }
      setProjects((prev) => mergePaginatedById(prev, page.projects));
      setProjectsNextBeforeId(page.nextBeforeId);
      setProjectsLoadingMore(false);
    } catch (err) {
      if (!mountedRef.current || controller.signal.aborted || projectsGenRef.current !== gen || currentUserIdRef.current !== targetUserId) {
        return;
      }
      setProjectsLoadingMore(false);
      setProjectsLoadMoreErrorRaw(err);
    }
  };

  const handleRefreshAll = () => {
    if (visibleProjectsLoading || view.policySaving) return;
    if (!activeProjectId) {
      void loadProjects(userId);
      return;
    }
    void loadPolicy(userId, activeProjectId, { conflictReload: view.policyConflict });
    void loadSweeps(userId, activeProjectId);
    void loadProposals(userId, activeProjectId);
  };

  const handleReloadPolicyAfterConflict = () => {
    if (!activeProjectId || view.policyLoading || view.policySaving) return;
    void loadPolicy(userId, activeProjectId, { conflictReload: true });
  };

  const submitPolicyUpdate = async (input: UpdateKnowledgeReviewPolicyInput, isUncertainRetry: boolean) => {
    if (!activeProjectId || isArchived) return;
    const targetUserId = userId;
    const targetProjectId = activeProjectId;
    const scopeKey = knowledgeReviewScopeKey(targetUserId, targetProjectId);
    const payload = buildUpdateKnowledgeReviewPolicyPayload(input);

    policyAbortRef.current?.abort();
    const controller = new AbortController();
    policyAbortRef.current = controller;
    const gen = ++policyGenRef.current;

    dispatch({ type: 'policy_save_started', scopeKey, isUncertainRetry });

    try {
      const saved = await updateKnowledgeReviewPolicy(targetProjectId, payload, controller.signal);
      if (!isCurrentCall(policyGenRef, gen, targetUserId, targetProjectId, controller.signal)) return;
      dispatch({ type: 'policy_save_succeeded', scopeKey, policy: saved });
      // Editing or disabling cancels an active scanning sweep on the Hub.
      void loadSweeps(targetUserId, targetProjectId);
      void loadProposals(targetUserId, targetProjectId);
    } catch (err) {
      if (!isCurrentCall(policyGenRef, gen, targetUserId, targetProjectId, controller.signal)) return;
      const code = extractKnowledgeReviewErrorCode(err) ?? null;
      if (code === INVALID_KNOWLEDGE_REVIEW_RESPONSE_CODE) {
        dispatch({ type: 'policy_save_failed', scopeKey, kind: 'malformed', code, raw: err });
        return;
      }
      const kind = classifyKnowledgeReviewPolicyError(err);
      if (kind === 'conflict') {
        dispatch({ type: 'policy_save_conflict', scopeKey });
        return;
      }
      if (kind === 'archived') {
        dispatch({ type: 'policy_save_archived', scopeKey });
        return;
      }
      if (kind === 'uncertain') {
        dispatch({ type: 'policy_save_uncertain', scopeKey, payload, code, raw: err });
        return;
      }
      dispatch({ type: 'policy_save_failed', scopeKey, kind, code, raw: err });
    }
  };

  const handleSavePolicy = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!activeProjectId || !view.policy || view.policySaving || view.policyLoading) return;
    if (isArchived || view.policyConflict || view.uncertainPolicyUpdate !== null || policyUnavailableOrMalformed) return;
    const input: UpdateKnowledgeReviewPolicyInput = {
      enabled: view.draftEnabled,
      expectedRevision: view.policy.revision,
      intervalSeconds: parseStrictWholeNumber(view.draftIntervalText),
    };
    const validationCode = validateUpdateKnowledgeReviewPolicyInput(input);
    if (validationCode) {
      dispatch({ type: 'policy_validation_failed', scopeKey: expectedScopeKey, validationCode });
      return;
    }
    void submitPolicyUpdate(input, false);
  };

  const handleRetryUncertainPolicyUpdate = () => {
    if (!view.uncertainPolicyUpdate || view.policySaving || view.policyLoading || isArchived) return;
    void submitPolicyUpdate(view.uncertainPolicyUpdate.payload, true);
  };

  const parsedDraftInterval = parseStrictWholeNumber(view.draftIntervalText);
  const draftIntervalPreview =
    Number.isSafeInteger(parsedDraftInterval) && parsedDraftInterval > 0
      ? formatKnowledgeReviewInterval(parsedDraftInterval, language)
      : '';
  const isDirty =
    view.policy !== null &&
    view.draftInitialized &&
    (view.draftEnabled !== view.policy.enabled || view.draftIntervalText.trim() !== String(view.policy.intervalSeconds));

  const policyUnavailableOrMalformed =
    view.policyErrorKind === 'unsupported' || view.policyErrorKind === 'not_found' || view.policyErrorKind === 'malformed';
  const formInputsDisabled = isArchived || !view.policy || view.policySaving || policyUnavailableOrMalformed;
  const saveButtonDisabled =
    formInputsDisabled || view.policyLoading || view.policyConflict || view.uncertainPolicyUpdate !== null;
  const uncertainPolicyDiverged =
    view.uncertainPolicyUpdate !== null &&
    (view.draftEnabled !== view.uncertainPolicyUpdate.payload.enabled ||
      view.draftIntervalText.trim() !== String(view.uncertainPolicyUpdate.payload.intervalSeconds));

  const statusBadge = (() => {
    if (view.policyLoading && !view.policy && !view.policyConflict && !view.policyErrorKind) {
      return { label: copy.statusLoading, className: 'border-border bg-muted text-muted-foreground' };
    }
    if (view.policyErrorKind === 'unsupported') {
      return { label: copy.statusUnsupported, className: 'border-border bg-muted text-muted-foreground' };
    }
    if (
      view.policyConflict ||
      view.policyErrorKind === 'malformed' ||
      view.policyErrorKind === 'not_found' ||
      view.policyErrorKind === 'uncertain' ||
      view.uncertainPolicyUpdate !== null
    ) {
      return { label: copy.statusError, className: 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300' };
    }
    if (isArchived) {
      return { label: copy.statusArchived, className: 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300' };
    }
    if (view.policy !== null) {
      return view.policy.enabled
        ? { label: copy.statusEnabled, className: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' }
        : { label: copy.statusDisabled, className: 'border-border bg-muted text-muted-foreground' };
    }
    return { label: copy.statusError, className: 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300' };
  })();

  const validationMessage = describeKnowledgeReviewPolicyValidation(view.validationCode, copy);
  const saveNoticeText = view.saveNotice
    ? view.saveNotice.enabled
      ? formatKnowledgeReviewText(copy.savedScheduleNotice, {
          revision: view.saveNotice.revision,
          nextAt: view.saveNotice.nextAt > 0 ? formatKnowledgeReviewTimestampUtc(view.saveNotice.nextAt, language) : copy.nextAtNotScheduled,
        })
      : formatKnowledgeReviewText(copy.savedDisabledNotice, { revision: view.saveNotice.revision })
    : null;
  const isRefreshingHeader = visibleProjectsLoading || (Boolean(activeProjectId) && view.policyLoading);

  return (
    <div data-testid="scheduled-knowledge-review-settings" className="min-w-0 space-y-3">
      {/* Header row */}
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <CalendarClock className="h-3.5 w-3.5 shrink-0 text-primary" />
            <h4 className="min-w-0 break-words text-xs font-semibold text-foreground">{copy.sectionTitle}</h4>
          </div>
          <p className="min-w-0 break-words text-[11px] leading-relaxed text-muted-foreground">{copy.sectionSubtitle}</p>
        </div>
        <Button type="button" size="sm" variant="secondary" className="h-7 shrink-0 gap-1 px-2 text-xs"
          onClick={handleRefreshAll} disabled={isRefreshingHeader || view.policySaving} data-testid="kr-refresh-btn">
          <RefreshCw className={cn('h-3 w-3 shrink-0', isRefreshingHeader && 'animate-spin')} />
          <span>{isRefreshingHeader ? copy.refreshing : copy.refresh}</span>
        </Button>
      </div>

      {/* Project selector */}
      <div className="min-w-0 space-y-2 rounded-md border border-border bg-background/70 p-2.5">
        {visibleProjectsLoading && visibleProjects.length === 0 ? (
          <p role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
            <span>{copy.loadingProjects}</span>
          </p>
        ) : visibleProjectsErrorRaw !== null && visibleProjects.length === 0 ? (
          <div role="alert" data-testid="kr-projects-error" className="min-w-0 space-y-2 rounded-md border border-destructive/30 bg-destructive/10 p-2 text-xs text-destructive">
            <div className="flex min-w-0 items-start gap-1.5">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 break-words">{describeProjectsLoadError(visibleProjectsErrorRaw, copy)}</span>
            </div>
            <Button type="button" size="sm" variant="secondary" className="h-7 px-2.5 text-xs" onClick={() => void loadProjects(userId)}>
              {copy.retry}
            </Button>
          </div>
        ) : visibleProjects.length === 0 ? (
          <div data-testid="kr-projects-empty" className="min-w-0 space-y-0.5 text-xs">
            <div className="font-medium text-foreground">{copy.emptyProjectsTitle}</div>
            <p className="break-words text-[11px] leading-relaxed text-muted-foreground">{copy.emptyProjectsDescription}</p>
          </div>
        ) : (
          <div className="min-w-0 space-y-2">
            <label className="block min-w-0 space-y-1 text-xs">
              <span className="font-medium text-foreground">{copy.projectSelectorLabel}</span>
              <select aria-label={copy.projectSelectorLabel} data-testid="kr-project-select" value={activeProjectId}
                onChange={(event) => handleSelectProject(event.target.value)}
                className="h-9 w-full min-w-0 max-w-full rounded-md border border-input bg-background px-2 text-xs text-foreground">
                {!activeProjectId && <option value="">{copy.projectSelectorPlaceholder}</option>}
                {visibleProjects.map((project) => {
                  const title = project.name.trim() || copy.untitledProject;
                  const archivedSuffix = isProjectArchived(project) ? ` (${copy.projectArchivedBadge})` : '';
                  return <option key={project.id} value={project.id}>{`${title}${archivedSuffix}`}</option>;
                })}
              </select>
            </label>

            {visibleProjectsNextBeforeId !== '' && (
              <Button type="button" size="sm" variant="secondary" className="h-7 gap-1 px-2.5 text-xs"
                onClick={() => void handleLoadMoreProjects()} disabled={visibleProjectsLoadingMore || visibleProjectsLoading} data-testid="kr-projects-load-more">
                {visibleProjectsLoadingMore && <Loader2 className="h-3 w-3 shrink-0 animate-spin" />}
                <span>{visibleProjectsLoadingMore ? copy.loadingMore : copy.loadMoreProjects}</span>
              </Button>
            )}

            {visibleProjectsLoadMoreErrorRaw !== null && (
              <div role="alert" className="flex min-w-0 items-start gap-1.5 rounded-md border border-destructive/30 bg-destructive/10 px-2 py-1.5 text-[11px] text-destructive">
                <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
                <span className="min-w-0 break-words">{describeProjectsLoadError(visibleProjectsLoadMoreErrorRaw, copy)}</span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Selected project panels */}
      {activeProjectId && (
        <div className="min-w-0 space-y-3">
          {isArchived && (
            <div role="status" data-testid="kr-archived-notice"
              className="flex min-w-0 items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-900 dark:text-amber-200">
              <Archive className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <div className="min-w-0 space-y-0.5">
                <div className="font-semibold break-words">{copy.archivedReadOnlyTitle}</div>
                <p className="text-[11px] leading-relaxed break-words">{copy.archivedReadOnlyDescription}</p>
              </div>
            </div>
          )}

          {/* Policy card */}
          <div className="min-w-0 space-y-3 rounded-md border border-border bg-background/70 p-2.5">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span className="text-xs font-semibold text-foreground">{copy.policyHeading}</span>
                <span data-testid="kr-policy-status"
                  className={cn('inline-flex max-w-full items-center rounded border px-1.5 py-0.5 text-[10px] font-medium leading-tight break-words', statusBadge.className)}>
                  {statusBadge.label}
                </span>
                {view.policy !== null && (
                  <span data-testid="kr-policy-revision"
                    className="inline-flex items-center rounded border border-border bg-muted/60 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                    {formatKnowledgeReviewText(copy.policyRevisionValue, { revision: view.policy.revision })}
                  </span>
                )}
              </div>
              {isDirty && !isArchived && !policyUnavailableOrMalformed && (
                <span className="inline-flex items-center rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:text-amber-300">
                  {copy.unsavedChangesBadge}
                </span>
              )}
            </div>

            {view.policy !== null && (
              <div className="grid min-w-0 grid-cols-1 gap-1.5 rounded-md border border-border/70 bg-muted/20 p-2 text-[11px] sm:grid-cols-2">
                <div className="min-w-0 space-y-0.5">
                  <div className="text-muted-foreground">{copy.intervalPreviewLabel}</div>
                  <div data-testid="kr-policy-saved-cadence" className="min-w-0 break-words font-medium text-foreground">
                    {formatKnowledgeReviewInterval(view.policy.intervalSeconds, language)}
                  </div>
                </div>
                <div className="min-w-0 space-y-0.5">
                  <div className="text-muted-foreground">{copy.nextAtLabel}</div>
                  <div data-testid="kr-policy-next-at" className="min-w-0 break-words font-mono text-foreground">
                    {view.policy.nextAt > 0 ? formatKnowledgeReviewTimestampUtc(view.policy.nextAt, language) : copy.nextAtNotScheduled}
                  </div>
                </div>
              </div>
            )}

            {view.policyLoading && view.policy === null && !view.policyErrorKind && (
              <p role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                <span>{copy.statusLoading}</span>
              </p>
            )}

            {/* 409 Conflict alert (preserves unsaved form values; requires explicit Reload) */}
            {view.policyConflict && (
              <div role="alert" data-testid="kr-policy-conflict" data-error-code="KNOWLEDGE_REVIEW_POLICY_CHANGED"
                className="min-w-0 space-y-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-900 dark:text-amber-200">
                <div className="flex min-w-0 items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <div className="min-w-0 space-y-1">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span className="font-semibold break-words">
                        {view.policyConflictRefetchFailed ? copy.conflictRefetchFailedTitle : copy.conflictTitle}
                      </span>
                      <code className="rounded border border-amber-500/30 bg-background/60 px-1 py-0.5 font-mono text-[10px] break-all">
                        KNOWLEDGE_REVIEW_POLICY_CHANGED
                      </code>
                    </div>
                    <p className="text-[11px] leading-relaxed break-words">
                      {view.policyConflictRefetchFailed ? copy.conflictRefetchFailedDescription : copy.errors.KNOWLEDGE_REVIEW_POLICY_CHANGED}
                    </p>
                    {view.policyConflictRefetchFailed && view.policyConflictRefetchErrorRaw !== null && (
                      <p className="text-[11px] leading-relaxed opacity-90 break-words">
                        {describeKnowledgeReviewPolicyError(view.policyConflictRefetchErrorRaw, copy)}
                      </p>
                    )}
                  </div>
                </div>
                <Button type="button" size="sm" variant="secondary" className="h-7 gap-1 px-2.5 text-xs"
                  onClick={handleReloadPolicyAfterConflict} disabled={view.policyLoading || view.policySaving} data-testid="kr-policy-reload">
                  <RefreshCw className={cn('h-3 w-3 shrink-0', view.policyLoading && 'animate-spin')} />
                  <span>{view.policyLoading ? copy.refreshing : copy.refresh}</span>
                </Button>
              </div>
            )}

            {/* Uncertain transport / 5xx / 408 / 429 banner with exact retry */}
            {view.uncertainPolicyUpdate !== null && (
              <div role="alert" data-testid="kr-policy-uncertain" data-error-code={view.uncertainPolicyUpdate.code || ''}
                className="min-w-0 space-y-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-900 dark:text-amber-200">
                <div className="flex min-w-0 items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <div className="min-w-0 space-y-1">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span className="font-semibold break-words">{copy.uncertainPolicyTitle}</span>
                      {view.uncertainPolicyUpdate.code && (
                        <code className="rounded border border-amber-500/30 bg-background/60 px-1 py-0.5 font-mono text-[10px] break-all">
                          {view.uncertainPolicyUpdate.code}
                        </code>
                      )}
                    </div>
                    <p className="text-[11px] leading-relaxed break-words">{copy.uncertainPolicyDescription}</p>
                    {uncertainPolicyDiverged && (
                      <p
                        data-testid="kr-policy-uncertain-diverged"
                        className="rounded border border-amber-500/35 bg-background/80 px-2 py-1 text-[11px] font-medium leading-relaxed break-words"
                      >
                        {copy.uncertainPolicyDraftChangedNote}
                      </p>
                    )}
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[10px]">
                      <span className="rounded border border-amber-500/30 bg-background/60 px-1.5 py-0.5 font-medium">
                        {view.uncertainPolicyUpdate.payload.enabled ? copy.statusEnabled : copy.statusDisabled}
                      </span>
                      <span className="rounded border border-amber-500/30 bg-background/60 px-1.5 py-0.5 font-mono">
                        {formatKnowledgeReviewText(copy.policyRevisionValue, { revision: view.uncertainPolicyUpdate.payload.expectedRevision })}
                      </span>
                      <span className="rounded border border-amber-500/30 bg-background/60 px-1.5 py-0.5 break-words">
                        {formatKnowledgeReviewInterval(view.uncertainPolicyUpdate.payload.intervalSeconds, language)}
                      </span>
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="button" size="sm" variant="secondary" className="h-7 gap-1 px-2.5 text-xs"
                    onClick={handleRetryUncertainPolicyUpdate} disabled={view.policySaving || view.policyLoading || isArchived}
                    data-testid="kr-policy-retry-update">
                    <RefreshCw className={cn('h-3 w-3 shrink-0', view.policyRetryingUncertain && 'animate-spin')} />
                    <span>{view.policyRetryingUncertain ? copy.retryingPolicyUpdateButton : copy.retryPolicyUpdateButton}</span>
                  </Button>
                  <Button type="button" size="sm" variant="ghost" className="h-7 gap-1 border border-border/80 px-2.5 text-xs"
                    onClick={handleRefreshAll} disabled={view.policySaving || view.policyLoading} data-testid="kr-policy-uncertain-refresh">
                    <RefreshCw className={cn('h-3 w-3 shrink-0', view.policyLoading && 'animate-spin')} />
                    <span>{view.policyLoading ? copy.refreshing : copy.refresh}</span>
                  </Button>
                </div>
              </div>
            )}

            {/* Policy error alert (unsupported / not_found / malformed / rejected / load error) */}
            {view.policyErrorKind !== null && (
              <div role="alert" data-testid="kr-policy-error" data-error-kind={view.policyErrorKind} data-error-code={view.policyErrorCode || ''}
                className={cn(
                  'min-w-0 space-y-2 rounded-md border p-2.5 text-xs',
                  view.policyErrorKind === 'unsupported'
                    ? 'border-border bg-muted/40 text-muted-foreground'
                    : 'border-destructive/30 bg-destructive/10 text-destructive',
                )}>
                <div className="flex min-w-0 items-start gap-2">
                  {view.policyErrorKind === 'unsupported' ? (
                    <ShieldOff className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  )}
                  <div className="min-w-0 space-y-1">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span className="font-semibold break-words">
                        {view.policyErrorKind === 'unsupported'
                          ? copy.unsupportedTitle
                          : view.policyErrorKind === 'not_found'
                            ? copy.notFoundTitle
                            : view.policyErrorKind === 'malformed'
                              ? copy.malformedResponseTitle
                              : copy.policyHeading}
                      </span>
                      {view.policyErrorCode && (
                        <code className="rounded border border-current/25 bg-background/60 px-1 py-0.5 font-mono text-[10px] break-all">
                          {view.policyErrorCode}
                        </code>
                      )}
                    </div>
                    <p className="text-[11px] leading-relaxed break-words">
                      {view.policyErrorKind === 'unsupported'
                        ? copy.unsupportedDescription
                        : view.policyErrorKind === 'not_found'
                          ? copy.notFoundDescription
                          : view.policyErrorKind === 'malformed'
                            ? copy.malformedResponseDescription
                            : describeKnowledgeReviewPolicyError(view.policyErrorRaw, copy)}
                    </p>
                  </div>
                </div>
                {view.policyErrorKind !== 'unsupported' && view.policyErrorKind !== 'rejected' && (
                  <Button type="button" size="sm" variant="secondary" className="h-7 gap-1 px-2.5 text-xs"
                    onClick={handleRefreshAll} disabled={view.policyLoading || view.policySaving}>
                    <RefreshCw className={cn('h-3 w-3 shrink-0', view.policyLoading && 'animate-spin')} />
                    <span>{copy.refresh}</span>
                  </Button>
                )}
              </div>
            )}

            {/* Saved schedule confirmation */}
            {saveNoticeText && (
              <div role="status" data-testid="kr-policy-saved-notice"
                className="flex min-w-0 items-start justify-between gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/10 p-2 text-xs text-emerald-800 dark:text-emerald-300">
                <div className="flex min-w-0 items-start gap-1.5">
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span className="min-w-0 break-words">{saveNoticeText}</span>
                </div>
                <button type="button" aria-label={copy.dismiss}
                  onClick={() => dispatch({ type: 'dismiss_save_notice', scopeKey: expectedScopeKey })}
                  className="shrink-0 rounded p-0.5 opacity-75 hover:opacity-100">
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {/* Editable policy form */}
            {view.policy !== null && (
              <form noValidate onSubmit={handleSavePolicy} className="min-w-0 space-y-3">
                <label className="flex min-w-0 items-start gap-2 text-xs">
                  <input type="checkbox" data-testid="kr-policy-enabled" checked={view.draftEnabled} disabled={formInputsDisabled}
                    onChange={(event) => dispatch({ type: 'policy_draft_enabled', scopeKey: expectedScopeKey, enabled: event.target.checked })}
                    className="mt-0.5 shrink-0" />
                  <span className="min-w-0 space-y-0.5">
                    <span className="block font-medium text-foreground break-words">{copy.enabledToggleLabel}</span>
                    <span className="block text-[11px] leading-relaxed text-muted-foreground break-words">{copy.enabledToggleHint}</span>
                  </span>
                </label>

                <div className="min-w-0 space-y-1.5">
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
                    <label htmlFor={`kr-interval-${activeProjectId}`} className="text-xs font-medium text-foreground">
                      {copy.intervalLabel}
                    </label>
                    <span className="text-[11px] text-muted-foreground">{copy.intervalPresetsLabel}</span>
                  </div>

                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    {KNOWLEDGE_REVIEW_INTERVAL_PRESET_DAYS.map((days) => {
                      const presetSeconds = days * 86400;
                      const active = parsedDraftInterval === presetSeconds;
                      return (
                        <button key={days} type="button" data-testid={`kr-interval-preset-${days}d`} aria-pressed={active}
                          disabled={formInputsDisabled}
                          onClick={() => dispatch({ type: 'policy_draft_interval', scopeKey: expectedScopeKey, intervalText: String(presetSeconds) })}
                          className={cn(
                            'rounded-md border px-2 py-1 text-xs font-medium transition-colors disabled:pointer-events-none disabled:opacity-50',
                            active ? 'border-primary/40 bg-primary/10 text-primary' : 'border-border bg-background text-muted-foreground hover:text-foreground',
                          )}>
                          {formatKnowledgeReviewText(copy.intervalPresetDay, { days })}
                        </button>
                      );
                    })}
                  </div>

                  <Input id={`kr-interval-${activeProjectId}`} type="number" inputMode="numeric"
                    min={KNOWLEDGE_REVIEW_INTERVAL_MIN_SECONDS} max={KNOWLEDGE_REVIEW_INTERVAL_MAX_SECONDS} step={1}
                    placeholder={copy.intervalCustomPlaceholder} data-testid="kr-policy-interval-seconds"
                    value={view.draftIntervalText} disabled={formInputsDisabled}
                    onChange={(event) => dispatch({ type: 'policy_draft_interval', scopeKey: expectedScopeKey, intervalText: event.target.value })}
                    className="h-9 bg-background font-mono text-xs" />

                  <div className="min-w-0 space-y-0.5 text-[11px] text-muted-foreground">
                    {draftIntervalPreview && (
                      <div className="break-words">
                        <span className="font-medium text-foreground">{copy.intervalPreviewLabel}:</span> {draftIntervalPreview}
                      </div>
                    )}
                    <div className="break-words">{copy.intervalRangeHint}</div>
                  </div>
                </div>

                {validationMessage && (
                  <div role="alert" data-testid="kr-policy-validation-error"
                    className="flex min-w-0 items-start gap-1.5 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs text-destructive">
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span className="min-w-0 break-words">{validationMessage}</span>
                  </div>
                )}

                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <Button type="submit" size="sm" className="h-8 gap-1.5 px-3 text-xs" disabled={saveButtonDisabled} data-testid="kr-policy-save">
                    {view.policySaving && !view.policyRetryingUncertain && <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />}
                    <span>{view.policySaving && !view.policyRetryingUncertain ? copy.savingPolicyButton : copy.savePolicyButton}</span>
                  </Button>
                  {isDirty && !isArchived && !policyUnavailableOrMalformed && (
                    <Button type="button" size="sm" variant="ghost" className="h-8 gap-1 px-2.5 text-xs" disabled={view.policySaving}
                      onClick={() => dispatch({ type: 'policy_draft_reset', scopeKey: expectedScopeKey })} data-testid="kr-policy-reset">
                      <RotateCcw className="h-3.5 w-3.5 shrink-0" />
                      <span>{copy.resetPolicyButton}</span>
                    </Button>
                  )}
                </div>

                <p className="min-w-0 break-words text-[11px] leading-relaxed text-muted-foreground">{copy.dispatchPauseNote}</p>
              </form>
            )}
          </div>

          <SweepReceiptsCard
            sweeps={view.sweeps}
            nextBeforeId={view.sweepsNextBeforeId}
            loading={view.sweepsLoading}
            loadingMore={view.sweepsLoadingMore}
            loadedOnce={view.sweepsLoadedOnce}
            errorRaw={view.sweepsErrorRaw}
            errorUnsupported={view.sweepsErrorUnsupported}
            loadMoreErrorRaw={view.sweepsLoadMoreErrorRaw}
            language={language}
            copy={copy}
            onRetry={() => void loadSweeps(userId, activeProjectId)}
            onLoadMore={() => {
              if (!view.sweepsLoading && !view.sweepsLoadingMore && view.sweepsNextBeforeId) {
                void loadSweeps(userId, activeProjectId, view.sweepsNextBeforeId);
              }
            }}
          />

          <ProposalHistoryCard
            proposals={view.proposals}
            nextBeforeId={view.proposalsNextBeforeId}
            loading={view.proposalsLoading}
            loadingMore={view.proposalsLoadingMore}
            loadedOnce={view.proposalsLoadedOnce}
            errorRaw={view.proposalsErrorRaw}
            errorUnsupported={view.proposalsErrorUnsupported}
            loadMoreErrorRaw={view.proposalsLoadMoreErrorRaw}
            language={language}
            copy={copy}
            onRetry={() => void loadProposals(userId, activeProjectId)}
            onLoadMore={() => {
              if (!view.proposalsLoading && !view.proposalsLoadingMore && view.proposalsNextBeforeId) {
                void loadProposals(userId, activeProjectId, view.proposalsNextBeforeId);
              }
            }}
          />
        </div>
      )}
    </div>
  );
}
