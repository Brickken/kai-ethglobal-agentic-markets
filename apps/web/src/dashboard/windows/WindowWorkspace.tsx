'use client';

import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { Flip, gsap, prefersReducedMotion } from '@/dashboard/motion';
import { DashboardWindow } from './DashboardWindow';
import { panelFrame, panelIds, panelLabels, type PanelId, type PanelState } from './windowLayout';
import { useWindowLayout } from './useWindowLayout';
import styles from './windows.module.css';

const titles: Record<PanelId, string> = {
  run: 'Kai · CRT terminal',
  overview: 'Overview',
  mandate: 'RAMS · Mandate',
  schedule: 'Autonomous trigger',
  history: 'History & live timeline',
  forecast: 'Forecast · ETH/USD scenarios',
  audit: 'HCS audit trail',
};

function dockAction({ closed, collapsed }: PanelState) {
  if (closed) return { label: 'Open', mark: '○' };
  if (collapsed) return { label: 'Expand', mark: '◐' };
  return { label: 'Focus', mark: '●' };
}

const windowElement = (id: PanelId) => document.getElementById(id);

/** Offset that moves the center of `from` onto the center of `to`. */
function centerOffset(from: DOMRect, to: DOMRect) {
  return {
    x: to.left + to.width / 2 - (from.left + from.width / 2),
    y: to.top + to.height / 2 - (from.top + from.height / 2),
  };
}

export function WindowWorkspace({ panels }: { panels: Record<PanelId, ReactNode> }) {
  const { stage, dimensions, layout, floating, layers, maximized, setMaximized, update, raise, reset } =
    useWindowLayout();
  const dock = useRef<HTMLElement>(null);
  const headers = useRef<Partial<Record<PanelId, HTMLElement | null>>>({});
  const pendingFlip = useRef<Flip.FlipState | null>(null);
  const pendingReveal = useRef<PanelId | null>(null);
  const animated = () => floating && !prefersReducedMotion();
  const dockButton = (id: PanelId) => dock.current?.querySelector<HTMLButtonElement>(`[data-panel="${id}"]`);

  // Runs after React has applied a layout change: play the transition that was prepared before it.
  useLayoutEffect(() => {
    const flip = pendingFlip.current;
    pendingFlip.current = null;
    if (flip) Flip.from(flip, { duration: 0.45, ease: 'power3.inOut' });

    const reveal = pendingReveal.current;
    pendingReveal.current = null;
    const element = reveal && windowElement(reveal);
    if (!reveal || !element) return;
    const button = dockButton(reveal);
    if (!button) return;
    // Genie-style restore: grow out of the dock button.
    const offset = centerOffset(element.getBoundingClientRect(), button.getBoundingClientRect());
    gsap.from(element, {
      ...offset,
      scale: 0.06,
      opacity: 0,
      duration: 0.45,
      ease: 'expo.out',
      clearProps: 'transform,opacity',
    });
  });

  function prepareFlip(ids: readonly PanelId[]) {
    if (!animated()) return;
    const elements = ids.map(windowElement).filter((element) => element !== null && !element.hidden);
    if (elements.length) pendingFlip.current = Flip.getState(elements);
  }

  /** Plays `exit` on the window, then applies `done` (which hides it) and clears the animation. */
  function leave(id: PanelId, exit: (element: HTMLElement) => gsap.TweenVars, done: () => void) {
    const element = windowElement(id);
    if (!element || !animated()) return done();
    gsap.to(element, {
      ...exit(element),
      onComplete: () => {
        done();
        requestAnimationFrame(() => gsap.set(element, { clearProps: 'transform,opacity' }));
      },
    });
  }

  // The page title fades out while a window covers it (dragged above the stage, or maximized).
  const coveringTitle =
    floating &&
    (maximized !== null ||
      panelIds.some((id) => {
        const state = layout[id];
        if (state.closed) return false;
        return panelFrame(id, dimensions.width, dimensions.height, state, dimensions.lift).top < 0;
      }));

  function activate(id: PanelId) {
    if (animated() && layout[id].closed) pendingReveal.current = id;
    update(id, { closed: false, collapsed: false });
    raise(id);
    requestAnimationFrame(() => {
      headers.current[id]?.focus({ preventScroll: floating });
    });
  }

  return (
    <>
      <div
        ref={stage}
        className={styles.stage}
        data-floating={floating}
        data-covering-title={coveringTitle}
        style={{ '--stage-lift': `${dimensions.lift}px` } as CSSProperties}
      >
        {panelIds.map((id) => {
          const isMaximized = maximized === id;
          const state = isMaximized ? { ...layout[id], collapsed: false } : layout[id];
          const { width, height, lift } = dimensions;
          const frame = floating ? panelFrame(id, width, height, state, lift) : undefined;
          const initial = floating ? panelFrame(id, width, height, { ...state, x: 0, y: 0 }) : undefined;
          const position = !frame
            ? undefined
            : isMaximized
              ? { left: 0, top: -lift, width, height: height + lift, zIndex: panelIds.length + 1 }
              : {
                  ...frame,
                  zIndex: layers.indexOf(id) + 1,
                  ...(state.collapsed ? { height: 'auto' } : {}),
                };
          const visibleState =
            frame && initial ? { ...state, x: frame.left - initial.left, y: frame.top - initial.top } : state;
          return (
            <DashboardWindow
              key={id}
              id={id}
              title={titles[id]}
              position={position}
              state={visibleState}
              maximized={isMaximized}
              headerRef={(header) => {
                headers.current[id] = header;
              }}
              onMove={(x, y) => {
                if (!initial) return;
                const shown = panelFrame(id, width, height, { ...state, x, y }, lift);
                update(id, { x: shown.left - initial.left, y: shown.top - initial.top });
              }}
              onResize={(w, h) => {
                const base = panelFrame(id, width, height, { ...state, w: 0, h: 0 }, lift);
                const shown = panelFrame(id, width, height, { ...state, w, h }, lift);
                update(id, { w: shown.width - base.width, h: shown.height - base.height });
              }}
              onDragFromMaximized={(clientX, clientY) => {
                // Like a desktop OS: dragging a maximized window restores its size under the pointer.
                const box = stage.current?.getBoundingClientRect();
                if (!box || !initial) return undefined;
                const restored = panelFrame(id, width, height, layout[id], lift);
                const ratio = (clientX - box.left) / width;
                const x = Math.round(clientX - box.left - restored.width * ratio - initial.left);
                const y = Math.round(clientY - box.top - 24 - initial.top);
                setMaximized(null);
                update(id, { x, y });
                return { x, y };
              }}
              onFocus={() => raise(id)}
              onToggle={() => {
                prepareFlip([id]);
                update(id, { collapsed: !state.collapsed });
              }}
              onMaximize={() => {
                prepareFlip([id]);
                setMaximized(isMaximized ? null : id);
                raise(id);
              }}
              onClose={() => {
                dockButton(id)?.focus();
                leave(
                  id,
                  (element) => {
                    // Genie-style close: shrink into the window's dock button.
                    const button = dockButton(id);
                    const offset = button
                      ? centerOffset(element.getBoundingClientRect(), button.getBoundingClientRect())
                      : { x: 0, y: 200 };
                    return { ...offset, scale: 0.06, opacity: 0, duration: 0.42, ease: 'power3.in' };
                  },
                  () => {
                    if (isMaximized) setMaximized(null);
                    update(id, { closed: true });
                  },
                );
              }}
            >
              {panels[id]}
            </DashboardWindow>
          );
        })}
      </div>
      <nav ref={dock} className={styles.dock} aria-label="Dashboard windows">
        {panelIds.map((id) => {
          const { label, mark } = dockAction(layout[id]);
          return (
            <button
              type="button"
              key={id}
              className={styles.dockButton}
              data-panel={id}
              data-closed={layout[id].closed}
              aria-controls={id}
              aria-label={`${label} ${panelLabels[id]}`}
              onClick={() => activate(id)}
            >
              <span aria-hidden>{mark}</span> {panelLabels[id]}
            </button>
          );
        })}
        <button
          type="button"
          className={styles.dockButton}
          onClick={() => {
            prepareFlip(panelIds);
            reset();
          }}
        >
          ↺ Reset layout
        </button>
      </nav>
    </>
  );
}
