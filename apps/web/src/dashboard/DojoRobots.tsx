'use client';

import { useRef } from 'react';
import { gsap, useGSAP } from './motion';
import styles from './scene.module.css';

/** Robot silhouette reused from the timeline simulator. */
function Fighter() {
  return (
    <svg viewBox="0 0 220 400" aria-hidden>
      <g fill="currentColor">
        <rect x="97" y="40" width="6" height="22" />
        <circle cx="100" cy="36" r="7" />
        <rect x="70" y="60" width="60" height="52" rx="14" />
        <rect x="92" y="108" width="16" height="14" />
        <path d="M60 122 H140 Q146 122 144 130 L130 222 H70 L56 130 Q54 122 60 122 Z" />
      </g>
      <rect x="78" y="80" width="44" height="11" rx="5.5" fill="rgb(255 222 0)" opacity="0.85" />
      <rect x="68" y="64" width="64" height="8" fill="#e8401c" />
      <path d="M130 66 L162 54 L158 64 Z M130 70 L160 84 L150 88 Z" fill="#e8401c" />
      <g fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
        <path d="M66 132 L38 180 L80 160" strokeWidth="18" />
        <path d="M134 132 L172 152 L212 142" strokeWidth="18" />
        <path d="M84 220 L58 300 L42 392" strokeWidth="22" />
        <path d="M116 220 L150 300 L170 392" strokeWidth="22" />
        <path d="M28 394 H54 M162 394 H190" strokeWidth="12" />
      </g>
      <rect x="70" y="208" width="60" height="9" fill="#e8401c" />
    </svg>
  );
}

export function DojoRobots() {
  const root = useRef<HTMLDivElement>(null);
  const cartwheel = useRef<HTMLDivElement>(null);
  const guard = useRef<HTMLDivElement>(null);

  useGSAP(
    () => {
      if (!cartwheel.current || !guard.current) return;
      const rollingFighter = cartwheel.current;
      const guardingFighter = guard.current;
      const motion = gsap.matchMedia();

      motion.add('(prefers-reduced-motion: no-preference)', () => {
        gsap.set(rollingFighter, { transformOrigin: '50% 56%' });
        gsap.set(guardingFighter, { transformOrigin: '50% 100%' });
        gsap.to(guardingFighter, {
          rotation: 2,
          duration: 2.4,
          repeat: -1,
          yoyo: true,
          ease: 'sine.inOut',
        });

        gsap
          .timeline({ delay: 0.8, repeat: -1, repeatDelay: 3.2 })
          .to(rollingFighter, { rotation: -12, xPercent: -5, yPercent: 3, duration: 0.28, ease: 'power2.out' })
          .to(rollingFighter, { rotation: 180, xPercent: 51, yPercent: -17, duration: 0.46, ease: 'power1.in' })
          .to(rollingFighter, { rotation: 360, xPercent: 106, yPercent: 0, duration: 0.46, ease: 'power1.out' })
          .to(rollingFighter, { xPercent: 0, duration: 0.7, ease: 'sine.inOut' }, '+=0.3')
          .set(rollingFighter, { rotation: 0 });
      });

      return () => motion.revert();
    },
    { scope: root },
  );

  return (
    <div ref={root} className={styles.dojoRobots} data-dojo-robots aria-hidden>
      <div className={styles.dojoLeft}>
        <div ref={cartwheel} data-dojo-fighter="cartwheel">
          <Fighter />
        </div>
      </div>
      <div className={styles.dojoRight}>
        <div ref={guard} data-dojo-fighter="guard">
          <Fighter />
        </div>
      </div>
    </div>
  );
}
