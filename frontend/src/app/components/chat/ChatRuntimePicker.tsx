import React from 'react';
import { CHAT_RUNTIME_ANTIGRAVITY } from '../../lib/chatRuntime';
import type { UIText } from '../../lib/i18n';
import type { ChatRuntime } from '../../lib/types';
import { cn } from '../../lib/utils';

export function ChatRuntimePicker({
  value,
  onChange,
  disabled = false,
  t,
}: {
  value: '' | ChatRuntime;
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
          className="inline-flex rounded-md border border-border bg-background p-0.5"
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
          <button
            type="button"
            disabled={disabled}
            aria-pressed={value === CHAT_RUNTIME_ANTIGRAVITY}
            data-testid="chat-runtime-option-antigravity"
            onClick={() => onChange(CHAT_RUNTIME_ANTIGRAVITY)}
            className={cn(
              'inline-flex min-h-8 items-center justify-center rounded px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50',
              value === CHAT_RUNTIME_ANTIGRAVITY
                ? 'bg-primary text-primary-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {t.chatRuntimeAntigravity}
          </button>
        </div>
      </div>
      <p className="text-[11px] leading-relaxed text-muted-foreground">{t.chatRuntimePickerHint}</p>
    </div>
  );
}
