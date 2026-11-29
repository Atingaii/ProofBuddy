import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { GripVertical } from 'lucide-react';
import { phoneQuery } from './MobileSurface';
import './orchestration-sidebar-layout.css';

type Sidebar = 'history' | 'configuration';
type SidebarPreference = { width: number; collapsed: boolean };
type Preferences = Record<Sidebar, SidebarPreference>;
type SidebarLayout = SidebarPreference & { min: number; max: number };

const storageKey = 'codexBridge.orchestrationSidebarLayout';
const centerMinWidth = 320;
const dividerWidth = 8;
const historySizes = { min: 192, preferred: 280, max: 456 };
const configurationSizes = { min: 240, preferred: 360, max: 560 };
const clampWidth = (width: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(width)));

function initialPreferences(): Preferences {
  let stored: Partial<Preferences> | undefined;
  try { stored = JSON.parse(window.localStorage.getItem(storageKey) || 'null') || undefined; } catch { /* Use defaults. */ }

  function restore(preference: SidebarPreference | undefined, sizes: typeof historySizes): SidebarPreference {
    const width = preference?.width;
    return {
      width: typeof width === 'number' && Number.isFinite(width) ? clampWidth(width, sizes.min, sizes.max) : sizes.preferred,
      collapsed: preference?.collapsed === true,
    };
  }

  return {
    history: restore(stored?.history, historySizes),
    configuration: restore(stored?.configuration, configurationSizes),
  };
}

function savePreferences(preferences: Preferences) {
  try { window.localStorage.setItem(storageKey, JSON.stringify(preferences)); } catch { /* Resizing still works without storage. */ }
}

function layoutSidebars(preferences: Preferences, workspaceWidth: number) {
  const historyOpen = !preferences.history.collapsed;
  const configurationOpen = !preferences.configuration.collapsed;
  const available = workspaceWidth - centerMinWidth - dividerWidth * (Number(historyOpen) + Number(configurationOpen));
  const spare = Math.max(0, available - historySizes.min - configurationSizes.min);
  const historyRoom = historySizes.min + Math.floor(spare / 2);

  function layout(side: Sidebar, sizes: typeof historySizes, budget: number): SidebarLayout {
    const max = Math.max(sizes.min, Math.min(sizes.max, budget));
    return { ...preferences[side], min: sizes.min, max, width: clampWidth(preferences[side].width, sizes.min, max) };
  }

  // Divide spare width independently of the preferred widths. Resizing one
  // sidebar within its range keeps the other sidebar at its current width.
  return {
    history: layout('history', historySizes, configurationOpen ? historyRoom : available),
    configuration: layout('configuration', configurationSizes, historyOpen ? configurationSizes.min + spare - (historyRoom - historySizes.min) : available),
  };
}

export function useOrchestrationSidebarLayout() {
  const containerRef = useRef<HTMLDivElement>(null);
  const [preferences, setPreferences] = useState(initialPreferences);
  const preferencesRef = useRef(preferences);
  const [desktop, setDesktop] = useState(() => typeof window !== 'undefined' && !window.matchMedia(phoneQuery).matches);
  const [workspaceWidth, setWorkspaceWidth] = useState(() => typeof window === 'undefined' ? 1440 : window.innerWidth);

  useEffect(() => {
    const media = window.matchMedia(phoneQuery);
    const update = () => setDesktop(!media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const update = () => setWorkspaceWidth(Math.round(container.getBoundingClientRect().width));
    update();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(container);
    if (!observer) window.addEventListener('resize', update);
    return () => {
      if (observer) observer.disconnect();
      else window.removeEventListener('resize', update);
    };
  }, []);

  function update(side: Sidebar, patch: Partial<SidebarPreference>, persist: boolean) {
    const current = preferencesRef.current;
    const changed = { ...current[side], ...patch };
    if (current[side].width === changed.width && current[side].collapsed === changed.collapsed) return;
    const next = { ...current, [side]: changed };
    preferencesRef.current = next;
    setPreferences(next);
    if (persist) savePreferences(next);
  }

  const panels = layoutSidebars(preferences, workspaceWidth);
  return {
    containerRef, desktop, panels,
    setCollapsed: (side: Sidebar, collapsed: boolean) => update(side, { collapsed }, true),
    changeWidth: (side: Sidebar, width: number, persist: boolean) => update(side, { width }, persist),
    saveWidths: () => savePreferences(preferencesRef.current),
  };
}

export function OrchestrationSidebarDivider({ side, panel, controls, label, changeWidth, saveWidths }: {
  side: Sidebar;
  panel: SidebarLayout;
  controls: string;
  label: string;
  changeWidth: (side: Sidebar, width: number, persist: boolean) => void;
  saveWidths: () => void;
}) {
  const drag = useRef<{ pointerId: number; x: number; width: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const direction = side === 'history' ? 1 : -1;
  if (panel.min === panel.max) {
    return <div className="orchestration-sidebar-divider" aria-hidden="true" />;
  }

  function finishDrag(event: React.PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointerId !== event.pointerId) return;
    drag.current = null;
    setDragging(false);
    saveWidths();
  }

  return <div
    className="orchestration-sidebar-divider"
    role="separator"
    aria-label={label}
    title={label}
    aria-controls={controls}
    aria-orientation="vertical"
    aria-valuenow={panel.width}
    aria-valuemin={panel.min}
    aria-valuemax={panel.max}
    aria-valuetext={`${panel.width} px`}
    tabIndex={0}
    data-resizing={dragging || undefined}
    onKeyDown={(event) => {
      let width = panel.width;
      const step = event.shiftKey ? 32 : 12;
      switch (event.key) {
        case 'ArrowLeft': width -= step * direction; break;
        case 'ArrowRight': width += step * direction; break;
        case 'Home': width = panel.min; break;
        case 'End': width = panel.max; break;
        default: return;
      }
      event.preventDefault();
      changeWidth(side, clampWidth(width, panel.min, panel.max), true);
    }}
    onPointerDown={(event) => {
      if (!event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      event.currentTarget.focus({ preventScroll: true });
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { pointerId: event.pointerId, x: event.clientX, width: panel.width };
      setDragging(true);
    }}
    onPointerMove={(event) => {
      const start = drag.current;
      if (!start || start.pointerId !== event.pointerId) return;
      const width = start.width + (event.clientX - start.x) * direction;
      changeWidth(side, clampWidth(width, panel.min, panel.max), false);
    }}
    onPointerUp={finishDrag}
    onPointerCancel={finishDrag}
    onLostPointerCapture={finishDrag}
  >
    <GripVertical className="orchestration-sidebar-grip" aria-hidden="true" />
  </div>;
}
