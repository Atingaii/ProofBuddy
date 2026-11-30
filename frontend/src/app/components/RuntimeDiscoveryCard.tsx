import React from 'react';
import { AlertTriangle, Info } from 'lucide-react';
import type { Agent } from '../lib/types';
import type { Language, UIText } from '../lib/i18n';
import {
  formatRuntimeDiscoveryDetectedCount,
  formatRuntimeDiscoveryUnsupportedVersion,
  formatRuntimeExecutableSurfaces,
  inspectRuntimeDiscovery,
} from '../lib/runtimeDiscovery';
import { cn } from '../lib/utils';

export function RuntimeDiscoveryCard({
  agent,
  language,
  t,
}: {
  agent: Agent;
  language: Language;
  t: UIText;
}) {
  const inspection = inspectRuntimeDiscovery(agent, language);

  return (
    <section
      aria-label={t.runtimeDiscoveryTitle}
      data-testid="runtime-discovery-card"
      data-discovery-state={inspection.status}
      className="min-w-0 rounded-md border border-border bg-muted/20 p-2.5"
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          {t.runtimeDiscoveryTitle}
        </h4>
        {inspection.status === 'detected' && (
          <span className="rounded border border-border bg-background/60 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-muted-foreground">
            {formatRuntimeDiscoveryDetectedCount(inspection.providers.length, t)}
          </span>
        )}
        {inspection.status === 'empty' && (
          <span className="rounded border border-border bg-background/60 px-1.5 py-0.5 text-[10px] text-muted-foreground">
            {t.runtimeDiscoveryEmptySummary}
          </span>
        )}
        {inspection.status === 'unsupported-version' && (
          <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums text-amber-700 dark:text-amber-300">
            {`v${inspection.version}`}
          </span>
        )}
      </div>

      {inspection.status === 'offline' && (
        <p className="mt-2 text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
          {t.runtimeDiscoveryOffline}
        </p>
      )}

      {inspection.status === 'legacy' && (
        <div className="mt-2 flex items-start gap-2 rounded-md border border-border bg-background/50 px-2.5 py-2 text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span>{t.runtimeDiscoveryLegacy}</span>
        </div>
      )}

      {inspection.status === 'unsupported-version' && (
        <div className="mt-2 flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-xs leading-relaxed text-amber-700 dark:text-amber-300 [overflow-wrap:anywhere]">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{formatRuntimeDiscoveryUnsupportedVersion(inspection.version, t)}</span>
        </div>
      )}

      {inspection.status === 'malformed' && (
        <div className="mt-2 flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-xs leading-relaxed text-amber-700 dark:text-amber-300 [overflow-wrap:anywhere]">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{t.runtimeDiscoveryMalformed}</span>
        </div>
      )}

      {inspection.status === 'empty' && (
        <p className="mt-2 text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
          {t.runtimeDiscoveryEmpty}
        </p>
      )}

      {inspection.status === 'detected' && (
        <>
          <p
            data-testid="runtime-discovery-disclaimer"
            className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground [overflow-wrap:anywhere]"
          >
            {t.runtimeDiscoveryDisclaimer}
          </p>
          <ul
            aria-label={t.runtimeDiscoveryListLabel}
            className="mt-2 divide-y divide-border/60 rounded-md border border-border/70 bg-background/40"
          >
            {inspection.providers.map((provider) => {
              const executableText =
                provider.executableSurfaces.length > 0
                  ? t.runtimeExecutionReportedCapabilities.replace(
                      '{surfaces}',
                      () => formatRuntimeExecutableSurfaces(provider.executableSurfaces, t),
                    )
                  : '';
              const partialBlockedSurface =
                provider.executionState === 'executable'
                  ? provider.chatApprovalBlocked
                    ? t.runtimeExecutionChat
                    : provider.orchestrationApprovalBlocked
                      ? t.runtimeExecutionOrchestration
                      : ''
                  : '';

              return (
                <li
                  key={provider.id}
                  data-testid={`runtime-provider-${provider.id}`}
                  data-execution-state={provider.executionState}
                  className="min-w-0 px-2.5 py-1.5"
                >
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
                    <span
                      className={cn(
                        'min-w-0 text-xs font-medium text-foreground [overflow-wrap:anywhere]',
                        !provider.knownProvider && 'font-mono',
                      )}
                    >
                      {provider.displayName}
                    </span>
                    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1">
                      {provider.executionState === 'executable' && (
                        <span className="inline-flex max-w-full items-center rounded border border-foreground/20 bg-foreground/5 px-1.5 py-0.5 text-[10px] font-medium leading-tight text-foreground [overflow-wrap:anywhere]">
                          {executableText}
                        </span>
                      )}
                      {partialBlockedSurface && (
                        <span
                          title={t.runtimeExecutionApprovalBlockedDetail}
                          className="inline-flex max-w-full items-center rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium leading-tight text-amber-700 dark:text-amber-300 [overflow-wrap:anywhere]"
                        >
                          {t.runtimeExecutionSurfaceBlocked.replace('{surface}', () => partialBlockedSurface)}
                        </span>
                      )}
                      {provider.executionState === 'blocked-by-approval' && (
                        <span
                          title={t.runtimeExecutionApprovalBlockedDetail}
                          className="inline-flex max-w-full items-center rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium leading-tight text-amber-700 dark:text-amber-300 [overflow-wrap:anywhere]"
                        >
                          {t.runtimeExecutionApprovalUnavailable}
                        </span>
                      )}
                      {provider.executionState === 'detected-only' && (
                        <span className="inline-flex max-w-full items-center rounded border border-border bg-background/60 px-1.5 py-0.5 text-[10px] font-medium leading-tight text-muted-foreground [overflow-wrap:anywhere]">
                          {t.runtimeExecutionDetectedOnly}
                        </span>
                      )}
                    </div>
                  </div>
                  {provider.executionState === 'blocked-by-approval' && (
                    <p className="mt-1 text-[11px] leading-snug text-amber-700 dark:text-amber-300 [overflow-wrap:anywhere]">
                      {t.runtimeExecutionApprovalBlockedDetail}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
