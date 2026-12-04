'use client';
// Layered background: each layer follows the pointer at its own depth (desktop) or the scroll (stacked mode).
import { useRef } from 'react';
import { gsap, prefersReducedMotion, useGSAP } from './motion';
import styles from './scene.module.css';
import type { TThemeId } from './themes';

/** Original palm silhouette (trunk + fronds), drawn for Kairos. */
function Palm({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 200 400" fill="currentColor" aria-hidden>
      <path d="M96 400 C 92 320, 88 250, 104 170 L 112 172 C 100 250, 104 320, 110 400 Z" />
      <path d="M108 170 C 70 140, 30 150, 4 182 C 40 160, 74 162, 104 182 Z" />
      <path d="M108 170 C 80 120, 40 104, 10 112 C 48 116, 80 134, 102 178 Z" />
      <path d="M108 170 C 112 120, 100 80, 70 60 C 96 90, 104 128, 104 176 Z" />
      <path d="M108 170 C 140 124, 176 118, 200 132 C 168 132, 140 148, 112 180 Z" />
      <path d="M108 170 C 150 160, 184 178, 196 210 C 172 186, 142 178, 112 182 Z" />
      <circle cx="104" cy="178" r="7" />
      <circle cx="114" cy="182" r="6" />
    </svg>
  );
}

/** Original agent silhouette for COBRA KAI: a robot agent in a fighting stance, with a red headband. */
function Agent({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 220 400" aria-hidden>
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

const LAYERS = [
  { className: 'layerStars', depth: 8 },
  { className: 'layerGrid', depth: 18 },
  { className: 'layerHorizon', depth: 34 },
  { className: 'layerOrbs', depth: 60 },
] as const;

/** Emblem behind the windows in the COBRA KAI theme (public/themes/cobra.webp). */
const COBRA_IMAGE = 'url(/themes/cobra.webp)';

export function ParallaxBackdrop({ scrolling, theme }: { scrolling: boolean; theme: TThemeId }) {
  const root = useRef<HTMLDivElement>(null);

  useGSAP(
    () => {
      if (prefersReducedMotion()) return;
      const layers = gsap.utils.toArray<HTMLElement>('[data-depth]');

      // Ambient drift so the scene breathes even without input.
      gsap.to(`.${styles.orb1}`, {
        xPercent: 18,
        yPercent: -12,
        duration: 14,
        repeat: -1,
        yoyo: true,
        ease: 'sine.inOut',
      });
      gsap.to(`.${styles.orb2}`, {
        xPercent: -22,
        yPercent: 10,
        duration: 18,
        repeat: -1,
        yoyo: true,
        ease: 'sine.inOut',
      });
      gsap.to(`.${styles.sweep}`, { yPercent: 900, duration: 9, repeat: -1, ease: 'none' });
      gsap.to(`.${styles.sun}`, { scale: 1.04, duration: 3.5, repeat: -1, yoyo: true, ease: 'sine.inOut' });
      gsap.fromTo(
        `.${styles.floor}`,
        { backgroundPosition: '0px 0px' },
        { backgroundPosition: '0px 60px', duration: 1.6, repeat: -1, ease: 'none' },
      );
      gsap.to(`.${styles.cobra}`, {
        scale: 1.03,
        yPercent: -1.5,
        duration: 4.5,
        repeat: -1,
        yoyo: true,
        ease: 'sine.inOut',
      });
      gsap.to(`.${styles.palms} svg`, {
        rotation: 1.6,
        transformOrigin: '50% 100%',
        duration: 4,
        repeat: -1,
        yoyo: true,
        ease: 'sine.inOut',
        stagger: 1.3,
      });

      if (scrolling) {
        for (const layer of layers) {
          gsap.to(layer, {
            y: () => -Number(layer.dataset.depth) * 6,
            ease: 'none',
            scrollTrigger: { start: 0, end: 'max', scrub: 0.6, invalidateOnRefresh: true },
          });
        }
        return; // the gsap context reverts these ScrollTriggers on cleanup
      }

      const movers = layers.map((layer) => ({
        depth: Number(layer.dataset.depth),
        x: gsap.quickTo(layer, 'x', { duration: 1.2, ease: 'power3.out' }),
        y: gsap.quickTo(layer, 'y', { duration: 1.2, ease: 'power3.out' }),
      }));
      const onPointer = (event: PointerEvent) => {
        const nx = event.clientX / window.innerWidth - 0.5;
        const ny = event.clientY / window.innerHeight - 0.5;
        for (const mover of movers) {
          mover.x(-nx * mover.depth);
          mover.y(-ny * mover.depth);
        }
      };
      window.addEventListener('pointermove', onPointer, { passive: true });
      return () => window.removeEventListener('pointermove', onPointer);
    },
    { dependencies: [scrolling, theme], scope: root, revertOnUpdate: true },
  );

  return (
    <div ref={root} className={styles.backdrop} aria-hidden>
      <div className={styles.scenery} data-depth={4}>
        <div className={styles.sky} />
        <div className={styles.sun} />
        <div className={styles.floor} />
      </div>
      {LAYERS.map((layer) => (
        <div key={layer.className} data-depth={layer.depth} className={`${styles.layer} ${styles[layer.className]}`}>
          {layer.className === 'layerOrbs' && (
            <>
              <span className={styles.orb1} />
              <span className={styles.orb2} />
            </>
          )}
        </div>
      ))}
      {theme === 'cobra' && (
        <div className={styles.scenery} data-depth={24}>
          <div className={styles.cobra} style={{ backgroundImage: COBRA_IMAGE }} />
        </div>
      )}
      <div className={styles.scenery} data-depth={46}>
        <div className={styles.palms}>
          {theme === 'cobra' ? (
            <>
              <Agent className={styles.palmLeft} />
              <Agent className={styles.palmRight} />
            </>
          ) : (
            <>
              <Palm className={styles.palmLeft} />
              <Palm className={styles.palmRight} />
            </>
          )}
        </div>
      </div>
      <div className={styles.sweep} />
      <div className={styles.vignette} />
    </div>
  );
}
