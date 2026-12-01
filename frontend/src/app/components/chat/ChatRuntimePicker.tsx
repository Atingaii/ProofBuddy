import React from 'react';
import { CHAT_RUNTIME_ANTIGRAVITY, CHAT_RUNTIME_OPENCODE } from '../../lib/chatRuntime';
import type { UIText } from '../../lib/i18n';
import type { ChatRuntime } from '../../lib/types';
import { cn } from '../../lib/utils';

const DEFAULT_AVAILABLE_RUNTIMES: readonly ChatRuntime[] = [CHAT_RUNTIME_ANTIGRAVITY];

function runtimeOptionLabel(runtime: ChatRuntime, t: UIText): string {
  if (runtime === CHAT_RUNTIME_OPENCODE) return t.chatRuntimeOpenCode;
  return t.chatRuntimeAntigravity;
}

export function ChatRuntimePicker({
  value,
  availableRuntimes = DEFAULT_AVAILABLE_RUNTIMES,
  onChange,
  disabled = false,
  t,
}: {
  value: '' | ChatRuntime;
  availableRuntimes?: readonly ChatRuntime[];
  onChange: (runtime: '' | ChatRuntime) => void;
  disabled?: boolean;
  t: UIText;
}) {
  return (
    <div
      className="w-full rounded-lg border border-border bg-muted/30 p-2.5 space-y-1.5 text-left"
      data-testid="chat-runtime-picker"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-foreground">{t.chatRuntimePickerLabel}</span>
        <div
          className="inline-flex flex-wrap rounded-md border border-border bg-background p-0.5"
          role="group"
          aria-label={t.chatRuntimePickerLabel}
        >
          <button
            type="button"
            disabled={disabled}
            aria-pressed={value === ''}
            data-testid="chat-runtime-option-default"
            onClick={() => onChange('')}
            className={cn(
              'inline-flex min-h-8 items-center justify-center rounded px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50',
              value === ''
                ? 'bg-primary text-primary-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {t.chatRuntimeDefault}
          </button>
          {availableRuntimes.map((runtime) => (
            <button
              key={runtime}
              type="button"
              disabled={disabled}
              aria-pressed={value === runtime}
              data-testid={`chat-runtime-option-${runtime}`}
              onClick={() => onChange(runtime)}
              className={cn(
                'inline-flex min-h-8 items-center justify-center rounded px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50',
                value === runtime
                  ? 'bg-primary text-primary-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {runtimeOptionLabel(runtime, t)}
            </button>
          ))}
        </div>
      </div>
      <p className="text-[11px] leading-relaxed text-muted-foreground">{t.chatRuntimePickerHint}</p>
    </div>
  );
}
