'use client';

import { useEffect, useRef, useState } from 'react';
import { defaultLayout, floatingMinWidth, panelIds, readLayout, type PanelId, type PanelState } from './windowLayout';

const storageKey = 'kai.dashboard.windows.v1';
const persistenceDelayMs = 180;
const serializedDefaultLayout = JSON.stringify(defaultLayout());

export function useWindowLayout() {
  const stage = useRef<HTMLDivElement>(null);
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 });
  const [layout, setLayout] = useState(defaultLayout);
  const [hydrated, setHydrated] = useState(false);
  const [layers, setLayers] = useState(panelIds);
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
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      setDimensions({ width, height });
    });
    observer.observe(element);
    return () => {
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

  function update(id: PanelId, patch: Partial<PanelState>) {
    setLayout((current) => ({ ...current, [id]: { ...current[id], ...patch } }));
  }

  function raise(id: PanelId) {
    setLayers((current) => (current.at(-1) === id ? current : [...current.filter((panel) => panel !== id), id]));
  }

  function reset() {
    setLayout(defaultLayout());
    setLayers(panelIds);
  }

  return { stage, dimensions, layout, floating, layers, update, raise, reset };
}
