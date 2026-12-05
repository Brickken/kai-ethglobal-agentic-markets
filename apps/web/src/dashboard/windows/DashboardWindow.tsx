'use client';

import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefCallback,
  useRef,
  useState,
} from 'react';
import { gsap, prefersReducedMotion, useGSAP } from '@/dashboard/motion';
import dashboard from '@/dashboard/dashboard.module.css';
import styles from './windows.module.css';
import type { PanelId, PanelState } from './windowLayout';

interface Props {
  id: PanelId;
  title: string;
  state: PanelState;
  maximized: boolean;
  position?: CSSProperties;
  headerRef: RefCallback<HTMLElement>;
  onMove: (x: number, y: number) => void;
  onResize: (w: number, h: number) => void;
  /** Restores a maximized window under the pointer; returns its new offset so the drag can continue. */
  onDragFromMaximized: (clientX: number, clientY: number) => { x: number; y: number } | undefined;
  onFocus: () => void;
  onToggle: () => void;
  onMaximize: () => void;
  onClose: () => void;
  children: ReactNode;
}

type Edge = 'e' | 's' | 'se';
const edges: Edge[] = ['e', 's', 'se'];

const arrowSteps: Record<string, [number, number]> = {
  ArrowLeft: [-16, 0],
  ArrowRight: [16, 0],
  ArrowUp: [0, -16],
  ArrowDown: [0, 16],
};

export function DashboardWindow({
  id,
  title,
  state,
  maximized,
  position,
  headerRef,
  onMove,
  onResize,
  onDragFromMaximized,
  onFocus,
  onToggle,
  onMaximize,
  onClose,
  children,
}: Props) {
  const root = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const firstRender = useRef(true);
  const drag = useRef<{ id: number; pointerX: number; pointerY: number; x: number; y: number }>(undefined);
  const resize = useRef<{ id: number; pointerX: number; pointerY: number; w: number; h: number; edge: Edge }>(
    undefined,
  );
  const [moving, setMoving] = useState(false);
  const resizable = Boolean(position) && !maximized && !state.collapsed;

  useGSAP(
    () => {
      if (firstRender.current) {
        firstRender.current = false;
        return;
      }
      const element = body.current;
      if (state.collapsed || state.closed) return;
      if (!element || prefersReducedMotion()) return;
      gsap.fromTo(
        element,
        { opacity: 0, y: -4 },
        { opacity: 1, y: 0, duration: 0.24, clearProps: 'opacity,transform' },
      );
    },
    { scope: root, dependencies: [state.collapsed, state.closed], revertOnUpdate: true },
  );

  function startDrag(event: PointerEvent<HTMLElement>) {
    const primaryButton = event.isPrimary && event.button === 0;
    if (!position || !primaryButton) return;
    if ((event.target as HTMLElement).closest('button')) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    const from = maximized ? onDragFromMaximized(event.clientX, event.clientY) : { x: state.x, y: state.y };
    if (!from) return;
    drag.current = { id: event.pointerId, pointerX: event.clientX, pointerY: event.clientY, ...from };
    setMoving(true);
  }

  function moveDrag(event: PointerEvent<HTMLElement>) {
    const start = drag.current;
    if (start?.id !== event.pointerId) return;
    onMove(start.x + event.clientX - start.pointerX, start.y + event.clientY - start.pointerY);
  }

  function endDrag(event: PointerEvent<HTMLElement>) {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = undefined;
    setMoving(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  }

  function startResize(edge: Edge, event: PointerEvent<HTMLElement>) {
    if (!resizable || !event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    resize.current = {
      id: event.pointerId,
      pointerX: event.clientX,
      pointerY: event.clientY,
      w: state.w,
      h: state.h,
      edge,
    };
    setMoving(true);
  }

  function moveResize(event: PointerEvent<HTMLElement>) {
    const start = resize.current;
    if (start?.id !== event.pointerId) return;
    const dx = start.edge === 's' ? 0 : event.clientX - start.pointerX;
    const dy = start.edge === 'e' ? 0 : event.clientY - start.pointerY;
    onResize(start.w + dx, start.h + dy);
  }

  function endResize(event: PointerEvent<HTMLElement>) {
    if (resize.current?.id !== event.pointerId) return;
    resize.current = undefined;
    setMoving(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  }

  function onHeaderKey(event: KeyboardEvent<HTMLElement>) {
    if (event.target !== event.currentTarget) return;
    const step = arrowSteps[event.key];
    if (step && position && !maximized && event.shiftKey && resizable) {
      event.preventDefault();
      onResize(state.w + step[0], state.h + step[1]);
    } else if (step && position && !maximized) {
      event.preventDefault();
      onMove(state.x + step[0], state.y + step[1]);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onToggle();
    }
  }

  return (
    <section
      id={id}
      ref={root}
      hidden={state.closed}
      data-collapsed={state.collapsed}
      data-maximized={maximized}
      data-moving={moving}
      aria-labelledby={`${id}-heading`}
      className={`${dashboard.panel} ${styles.window}`}
      style={position}
      onFocus={onFocus}
      onPointerDownCapture={onFocus}
    >
      <header
        ref={headerRef}
        className={styles.titleBar}
        tabIndex={0}
        aria-label={
          position
            ? `${title}. Use arrow keys to move, Shift+arrows to resize, or Enter to fold.`
            : `${title}. Press Enter to fold.`
        }
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
        onKeyDown={onHeaderKey}
        onDoubleClick={(event) => {
          if (!(event.target as HTMLElement).closest('button')) onToggle();
        }}
      >
        <span className={dashboard.orb} aria-hidden />
        <h2 id={`${id}-heading`} className={styles.title}>
          {title}
        </h2>
        <button
          type="button"
          className={styles.control}
          aria-label={`${state.collapsed ? 'Expand' : 'Collapse'} ${title}`}
          aria-expanded={!state.collapsed}
          aria-controls={`${id}-body`}
          onClick={onToggle}
        >
          {state.collapsed ? '▸' : '▾'}
        </button>
        <button
          type="button"
          className={styles.control}
          aria-label={`${maximized ? 'Restore' : 'Maximize'} ${title}`}
          aria-pressed={maximized}
          onClick={onMaximize}
        >
          {maximized ? '❐' : '□'}
        </button>
        <button type="button" className={styles.control} aria-label={`Close ${title}`} onClick={onClose}>
          ×
        </button>
      </header>
      <div id={`${id}-body`} ref={body} className={`${dashboard.panelBody} ${styles.body}`} inert={state.collapsed}>
        {children}
      </div>
      {resizable &&
        edges.map((edge) => (
          <span
            key={edge}
            className={styles.resize}
            data-edge={edge}
            aria-hidden
            onPointerDown={(event) => startResize(edge, event)}
            onPointerMove={moveResize}
            onPointerUp={endResize}
            onPointerCancel={endResize}
            onLostPointerCapture={endResize}
          />
        ))}
    </section>
  );
}
