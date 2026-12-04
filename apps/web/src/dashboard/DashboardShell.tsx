'use client';

import { type ReactNode, useEffect, useState, useRef } from 'react';
import { ParallaxBackdrop } from './ParallaxBackdrop';
import { themeOf } from './themes';
import { useTheme } from './useTheme';
import scene from './scene.module.css';
import styles from './dashboard.module.css';

const sections = [
  ['run', 'Terminal'],
  ['overview', 'Overview'],
  ['mandate', 'Mandate'],
  ['history', 'History'],
  ['audit', 'Audit'],
] as const;

export function DashboardShell({
  children,
  account,
  showNavigation = true,
}: {
  children: ReactNode;
  account?: ReactNode;
  showNavigation?: boolean;
}) {
  const wipe = useRef<HTMLDivElement>(null);
  const { theme, cycle } = useTheme(wipe);
  const [isStacked, setIsStacked] = useState<boolean>();
  const currentTheme = themeOf(theme);

  useEffect(() => {
    const media = matchMedia('(max-width: 899px)');
    const sync = () => setIsStacked(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);

  return (
    <div className={`${scene.desktop} ${styles.shell}`} data-theme={theme}>
      <ParallaxBackdrop scrolling={isStacked} theme={theme} />
      <div ref={wipe} className={scene.wipe} aria-hidden />
      <header className={styles.topBar}>
        <div className={styles.brand}>
          <span className={styles.orb} aria-hidden />
          Kai / Agentic Markets
        </div>
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.button}
            onClick={cycle}
            aria-label={`Theme: ${currentTheme.label}. Switch theme`}
          >
            <span aria-hidden>{currentTheme.icon}</span> {currentTheme.label}
          </button>
          {account}
        </div>
      </header>
      <div className={`${styles.workspace} ${showNavigation ? '' : styles.centered}`}>
        {showNavigation && (
          <nav className={styles.nav} aria-label="Dashboard sections">
            {sections.map(([id, label]) => (
              <a href={`#${id}`} key={id}>
                {label}
              </a>
            ))}
          </nav>
        )}
        <main className={styles.content}>{children}</main>
      </div>
    </div>
  );
}
