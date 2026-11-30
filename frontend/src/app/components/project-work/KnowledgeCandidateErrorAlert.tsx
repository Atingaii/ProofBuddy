import React from 'react';
import { AlertCircle, RefreshCw, X } from 'lucide-react';
import {
  describeProjectKnowledgeCandidateError,
  type ProjectKnowledgeCandidatesText,
} from '../../lib/projectKnowledgeCandidatesI18n';
import { cn } from '../../lib/utils';
import { Button } from '../ui';

export type CandidateErrorState = {
  code?: string;
  raw: unknown;
};

export type KnowledgeCandidateErrorAlertProps = {
  error: CandidateErrorState;
  kt: ProjectKnowledgeCandidatesText;
  testId: string;
  retryTestId?: string;
  onRetry?: () => void;
  retryDisabled?: boolean;
  retryLabel?: string;
  onDismiss?: () => void;
  dismissLabel?: string;
};

export function KnowledgeCandidateErrorAlert({
  error,
  kt,
  testId,
  retryTestId,
  onRetry,
  retryDisabled,
  retryLabel,
  onDismiss,
  dismissLabel,
}: KnowledgeCandidateErrorAlertProps) {
  const message = describeProjectKnowledgeCandidateError(error.raw, kt);
  return (
    <div
      role="alert"
      data-testid={testId}
      data-error-code={error.code || ''}
      className="work-alert-error rounded-lg p-3 space-y-2 text-xs"
    >
      <div className="flex items-start justify-between gap-2 min-w-0">
        <div className="flex items-start gap-2 min-w-0 flex-1">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="min-w-0 flex-1 space-y-1">
            {error.code && (
              <div>
                <code className="work-error-code-pill">{error.code}</code>
              </div>
            )}
            <p className="leading-relaxed break-words">{message}</p>
          </div>
        </div>
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label={dismissLabel || kt.dismissPendingButton}
            className="work-icon-btn inline-flex h-6 w-6 shrink-0 items-center justify-center rounded opacity-75 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      {onRetry && (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="gap-1.5"
          onClick={onRetry}
          disabled={retryDisabled}
          data-testid={retryTestId}
        >
          <RefreshCw className={cn('h-3.5 w-3.5', retryDisabled && 'animate-spin')} />
          <span>{retryLabel || kt.refresh}</span>
        </Button>
      )}
    </div>
  );
}
