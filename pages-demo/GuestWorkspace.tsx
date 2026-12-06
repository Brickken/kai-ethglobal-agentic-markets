import { useRef, type CSSProperties, type ReactNode } from 'react';
import { DashboardWindow } from '@/dashboard/windows/DashboardWindow';
import { useWindowLayout } from '@/dashboard/windows/useWindowLayout';
import { panelFrame, panelLabels, type PanelState } from '@/dashboard/windows/windowLayout';
import styles from '@/dashboard/windows/windows.module.css';

const guestPanels = ['run', 'overview', 'mandate', 'schedule', 'history', 'audit'] as const;
type GuestPanel = (typeof guestPanels)[number];

const titles: Record<GuestPanel, string> = {
  run: 'Kai · CRT terminal',
  overview: 'Asset · KUSD',
  mandate: 'RAMS · Mandate',
  schedule: 'Mandate validity',
  history: 'Timeline · Recorded runs',
  audit: 'HCS · Audit trail',
};

export function GuestWorkspace({ panels }: { panels: Record<GuestPanel, ReactNode> }) {
  const { stage, dimensions, layout, floating, layers, maximized, setMaximized, update, raise, reset } =
    useWindowLayout();
  const headers = useRef<Partial<Record<GuestPanel, HTMLElement | null>>>({});
  const dockButtons = useRef<Partial<Record<GuestPanel, HTMLButtonElement | null>>>({});
  const { width, height, lift } = dimensions;

  function frame(id: GuestPanel, state: PanelState, titleLift = lift) {
    // The guest timeline occupies the space the operator console shares with Forecast.
    const extraWidth = id === 'history' ? Math.ceil(width / 2) + 14 : 0;
    return panelFrame(id, width, height, { ...state, w: state.w + extraWidth }, titleLift);
  }

  const coveringTitle =
    floating && (maximized !== null || guestPanels.some((id) => !layout[id].closed && frame(id, layout[id]).top < 0));

  function show(id: GuestPanel) {
    update(id, { closed: false, collapsed: false });
    if (maximized !== id) setMaximized(null);
    raise(id);
    requestAnimationFrame(() => headers.current[id]?.focus({ preventScroll: floating }));
  }

  return (
    <>
      <div
        ref={stage}
        className={styles.stage}
        data-floating={floating}
        data-covering-title={coveringTitle}
        style={{ '--stage-lift': `${lift}px` } as CSSProperties}
      >
        {guestPanels.map((id) => {
          const saved = layout[id];
          const isMaximized = maximized === id;
          const state = isMaximized ? { ...saved, collapsed: false } : saved;
          const shown = frame(id, state);
          const initial = frame(id, { ...state, x: 0, y: 0 }, 0);
          const position = isMaximized
            ? { left: 0, top: -lift, width, height: height + lift, zIndex: layers.length + 1 }
            : { ...shown, height: state.collapsed ? 'auto' : shown.height, zIndex: layers.indexOf(id) + 1 };

          return (
            <DashboardWindow
              key={id}
              id={id}
              title={titles[id]}
              state={floating ? { ...state, x: shown.left - initial.left, y: shown.top - initial.top } : state}
              maximized={isMaximized}
              position={floating ? position : undefined}
              headerRef={(header) => {
                headers.current[id] = header;
              }}
              onMove={(x, y) => {
                const next = frame(id, { ...state, x, y });
                update(id, { x: next.left - initial.left, y: next.top - initial.top });
              }}
              onResize={(w, h) => {
                const defaultSize = frame(id, { ...state, w: 0, h: 0 });
                const next = frame(id, { ...state, w, h });
                update(id, { w: next.width - defaultSize.width, h: next.height - defaultSize.height });
              }}
              onDragFromMaximized={(clientX, clientY) => {
                const box = stage.current?.getBoundingClientRect();
                if (!box || width === 0) return undefined;
                const horizontal = clientX - box.left;
                const next = frame(id, {
                  ...saved,
                  x: horizontal - (shown.width * horizontal) / width - initial.left,
                  y: clientY - box.top - 24 - initial.top,
                });
                const offset = { x: next.left - initial.left, y: next.top - initial.top };
                setMaximized(null);
                update(id, offset);
                return offset;
              }}
              onFocus={() => raise(id)}
              onToggle={() => {
                if (isMaximized) setMaximized(null);
                update(id, { collapsed: !state.collapsed });
              }}
              onMaximize={() => {
                setMaximized(isMaximized ? null : id);
                raise(id);
              }}
              onClose={() => {
                if (isMaximized) setMaximized(null);
                update(id, { closed: true });
                dockButtons.current[id]?.focus();
              }}
            >
              {panels[id]}
            </DashboardWindow>
          );
        })}
      </div>
      <nav className={styles.dock} aria-label="Dashboard windows">
        {guestPanels.map((id) => {
          const { closed, collapsed } = layout[id];
          const action = closed ? 'Open' : collapsed ? 'Expand' : 'Focus';
          return (
            <button
              type="button"
              key={id}
              ref={(button) => {
                dockButtons.current[id] = button;
              }}
              className={styles.dockButton}
              data-closed={closed}
              aria-controls={id}
              aria-label={`${action} ${panelLabels[id]}`}
              onClick={() => show(id)}
            >
              <span aria-hidden>{closed ? '○' : collapsed ? '◐' : '●'}</span>{' '}
              {id === 'schedule' ? 'Validity' : panelLabels[id]}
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
