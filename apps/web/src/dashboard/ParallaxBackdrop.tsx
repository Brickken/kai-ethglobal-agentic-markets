'use client';
// Layered background: each layer follows the pointer at its own depth (desktop) or the scroll (stacked mode).
import { useRef } from 'react';
import dojoCobra from './dojo-cobra.webp';
import { gsap, prefersReducedMotion, useGSAP } from './motion';
import styles from './scene.module.css';
import type { TThemeId } from './themes';

const LAYERS = [
  { className: 'layerStars', depth: 8 },
  { className: 'layerGrid', depth: 18 },
  { className: 'layerHorizon', depth: 34 },
  { className: 'layerOrbs', depth: 60 },
] as const;

export function ParallaxBackdrop({ scrolling, theme }: { scrolling?: boolean; theme: TThemeId }) {
  const root = useRef<HTMLDivElement>(null);

  useGSAP(
    () => {
      if (scrolling === undefined || prefersReducedMotion()) return;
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
      if (theme === 'dojo')
        gsap.to(`.${styles.cobra}`, {
          rotation: 1.2,
          transformOrigin: '50% 100%',
          duration: 4,
          repeat: -1,
          yoyo: true,
          ease: 'sine.inOut',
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
      <div className={styles.scenery} data-depth={46}>
        {theme === 'dojo' && <div className={styles.cobra} style={{ backgroundImage: `url(${dojoCobra.src})` }} />}
      </div>
      <div className={styles.sweep} />
      <div className={styles.vignette} />
    </div>
  );
}
