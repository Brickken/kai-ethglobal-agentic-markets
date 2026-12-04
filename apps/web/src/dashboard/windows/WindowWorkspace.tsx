'use client';

import { useRef, type ReactNode } from 'react';
import { DashboardWindow } from './DashboardWindow';
import { panelFrame, panelIds, panelLabels, type PanelId } from './windowLayout';
import { useWindowLayout } from './useWindowLayout';
import styles from './windows.module.css';

const titles: Record<PanelId, string> = {
  run: 'Kai · CRT terminal',
  overview: 'Overview',
  mandate: 'RAMS · Mandate',
  schedule: 'Autonomous trigger',
  history: 'History & live timeline',
  audit: 'HCS audit trail',
};

export function WindowWorkspace({ panels }: { panels: Record<PanelId, ReactNode> }) {
  const { stage, dimensions, layout, floating, layers, update, raise, reset } = useWindowLayout();
  const dock = useRef<HTMLElement>(null);

  function activate(id: PanelId) {
    update(id, { closed: false, collapsed: false });
    raise(id);
    requestAnimationFrame(() => {
      const header = document.querySelector<HTMLElement>(`#${id} > header`);
      header?.focus({ preventScroll: floating });
    });
  }

  return (
    <>
      <div ref={stage} className={styles.stage} data-floating={floating}>
        {panelIds.map((id) => {
          const state = layout[id];
          const frame = floating ? panelFrame(id, dimensions.width, dimensions.height, state) : undefined;
          const initial = floating
            ? panelFrame(id, dimensions.width, dimensions.height, { ...state, x: 0, y: 0 })
            : undefined;
          const position = frame
            ? {
                ...frame,
                zIndex: layers.indexOf(id) + 1,
                ...(state.collapsed ? { height: 'auto' } : {}),
              }
            : undefined;
          const visibleState =
            frame && initial ? { ...state, x: frame.left - initial.left, y: frame.top - initial.top } : state;
          return (
            <DashboardWindow
              key={id}
              id={id}
              title={titles[id]}
              position={position}
              state={visibleState}
              onMove={(x, y) => {
                if (!initial) return;
                const shown = panelFrame(id, dimensions.width, dimensions.height, { ...state, x, y });
                update(id, { x: shown.left - initial.left, y: shown.top - initial.top });
              }}
              onFocus={() => raise(id)}
              onToggle={() => update(id, { collapsed: !state.collapsed })}
              onClose={() => {
                dock.current?.querySelector<HTMLButtonElement>(`[data-panel="${id}"]`)?.focus();
                update(id, { closed: true });
              }}
            >
              {panels[id]}
            </DashboardWindow>
          );
        })}
      </div>
      <nav ref={dock} className={styles.dock} aria-label="Dashboard windows">
        {panelIds.map((id) => {
          const { closed, collapsed } = layout[id];
          return (
            <button
              type="button"
              key={id}
              className={styles.dockButton}
              data-panel={id}
              aria-controls={id}
              aria-label={`${closed ? 'Open' : collapsed ? 'Expand' : 'Focus'} ${panelLabels[id]}`}
              onClick={() => activate(id)}
            >
              <span aria-hidden>{closed ? '○' : collapsed ? '◐' : '●'}</span> {panelLabels[id]}
            </button>
          );
        })}
        <button type="button" className={styles.dockButton} onClick={reset}>
          ↺ Reset layout
        </button>
      </nav>
    </>
  );
}
