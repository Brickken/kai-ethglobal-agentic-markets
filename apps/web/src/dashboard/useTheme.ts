'use client';

import { type RefObject, useEffect, useRef, useState } from 'react';
import { gsap, prefersReducedMotion } from './motion';
import { DEFAULT_THEME, isThemeId, nextTheme, type TThemeId } from './themes';

const STORAGE_KEY = 'kai.theme.v1';

function readTheme(): TThemeId {
  const queryTheme = new URLSearchParams(location.search).get('theme');
  if (queryTheme === 'cobra') return 'dojo';
  if (isThemeId(queryTheme)) return queryTheme;

  try {
    const savedTheme = localStorage.getItem(STORAGE_KEY);
    if (savedTheme === 'cobra') return 'dojo';
    return isThemeId(savedTheme) ? savedTheme : DEFAULT_THEME;
  } catch {
    return DEFAULT_THEME;
  }
}

export function useTheme(wipe: RefObject<HTMLDivElement | null>) {
  const [theme, setTheme] = useState<TThemeId>(DEFAULT_THEME);
  const transition = useRef<ReturnType<typeof gsap.timeline> | null>(null);

  useEffect(() => {
    const frame = requestAnimationFrame(() => setTheme(readTheme()));
    return () => {
      cancelAnimationFrame(frame);
      transition.current?.kill();
    };
  }, []);

  function cycle() {
    if (transition.current?.isActive()) return;

    const next = nextTheme(theme);
    const applyTheme = () => {
      setTheme(next);
      try {
        localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // The current selection still works when storage is disabled.
      }
    };

    if (!wipe.current || prefersReducedMotion()) {
      applyTheme();
      return;
    }

    transition.current = gsap
      .timeline()
      .set(wipe.current, { visibility: 'visible', xPercent: -110, opacity: 0.95 })
      .to(wipe.current, { xPercent: 0, duration: 0.35, ease: 'power3.in' })
      .add(applyTheme)
      .to(wipe.current, { xPercent: 110, duration: 0.5, ease: 'power3.out' })
      .set(wipe.current, { visibility: 'hidden' });
  }

  return { theme, cycle };
}
