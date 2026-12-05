'use client';

import { useEffect, useRef, useState } from 'react';
import { defaultLayout, floatingMinWidth, panelIds, readLayout, type PanelId, type PanelState } from './windowLayout';

const storageKey = 'kai.dashboard.windows.v1';
const persistenceDelayMs = 180;
const serializedDefaultLayout = JSON.stringify(defaultLayout());

export function useWindowLayout() {
  const stage = useRef<HTMLDivElement>(null);
  const [dimensions, setDimensions] = useState({ width: 0, height: 0, lift: 0 });
  const [layout, setLayout] = useState(defaultLayout);
  const [hydrated, setHydrated] = useState(false);
  const [layers, setLayers] = useState(panelIds);
  const [maximized, setMaximized] = useState<PanelId | null>(null);
  const floating = dimensions.width >= floatingMinWidth;

  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    const frame = requestAnimationFrame(() => {
      try {
        setLayout(readLayout(window.localStorage.getItem(storageKey)));
      } catch {
        // Layout remains usable without local storage.
      }
      setHydrated(true);
    });
    // Free space between the top bar and the stage (the page title) that dragged windows may cover.
    const measure = () => {
      const topBar = element.ownerDocument.querySelector('[data-top-bar]');
      const gap = topBar ? element.getBoundingClientRect().top - topBar.getBoundingClientRect().bottom - 12 : 0;
      setDimensions({ width: element.clientWidth, height: element.clientHeight, lift: Math.max(0, Math.round(gap)) });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    window.addEventListener('resize', measure);
    return () => {
      window.removeEventListener('resize', measure);
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);

  useEffect(() => {
    if (!hydrated) return;

    let saved = false;
    function persist() {
      if (saved) return;
      saved = true;
      try {
        const serializedLayout = JSON.stringify(layout);
        if (serializedLayout === serializedDefaultLayout) window.localStorage.removeItem(storageKey);
        else window.localStorage.setItem(storageKey, serializedLayout);
      } catch {
        // The current layout can still be changed during this session.
      }
    }

    const timer = setTimeout(persist, persistenceDelayMs);
    window.addEventListener('pagehide', persist);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('pagehide', persist);
    };
  }, [hydrated, layout]);

  useEffect(() => {
    if (!maximized) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMaximized(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [maximized]);

  function update(id: PanelId, patch: Partial<PanelState>) {
    setLayout((current) => ({ ...current, [id]: { ...current[id], ...patch } }));
  }

  function raise(id: PanelId) {
    setLayers((current) => (current.at(-1) === id ? current : [...current.filter((panel) => panel !== id), id]));
  }

  function reset() {
    setLayout(defaultLayout());
    setLayers(panelIds);
    setMaximized(null);
  }

  return { stage, dimensions, layout, floating, layers, maximized, setMaximized, update, raise, reset };
}
