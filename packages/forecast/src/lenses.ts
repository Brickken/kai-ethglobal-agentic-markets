// Lenses turn one quantile forecast into a concrete price path that can be replayed. Each lens is a different
// "situation" for the same asset: the median, either band edge, a seeded walk inside the band, or a break beyond it.
// Ported from timeline-sim-next (src/domain/forecast/lenses.ts).
import type { ForecastBand } from './types.ts';

export const FORECAST_LENSES = ['median', 'bear', 'bull', 'fan', 'break'] as const;
export type ForecastLens = (typeof FORECAST_LENSES)[number];

export const LENS_INFO: Record<ForecastLens, { title: string; summary: string }> = {
  median: { title: 'Median path', summary: 'Follows the forecast median (p50): the mandate was sized for this.' },
  bear: { title: 'Bear band', summary: 'Follows the lower band (p10): a bad but forecastable stretch.' },
  bull: { title: 'Bull band', summary: 'Follows the upper band (p90): a rally.' },
  fan: { title: 'Fan walk', summary: 'A seeded walk that wanders inside p10–p90, like one plausible future.' },
  break: {
    title: 'Band break',
    summary: 'Median until a third of the way in, then a gap far below p10 (outside the model) and partial recovery.',
  },
};

/** Small deterministic PRNG (mulberry32), so a seeded fan walk is the same on every run. */
export function seededRng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

const at = (values: readonly number[], index: number) => values[Math.min(index, values.length - 1)] ?? 0;

/** Price between p10 and p90 for a quantile u in [0,1] (piecewise linear through p50). */
const inBand = (band: ForecastBand, index: number, u: number) => {
  const low = at(band.p10, index);
  const mid = at(band.p50, index);
  const high = at(band.p90, index);
  return u < 0.5 ? low + (mid - low) * (u / 0.5) : mid + (high - mid) * ((u - 0.5) / 0.5);
};

/** How far below p10 the break lens gaps, in multiples of the p10–p50 distance. */
const BREAK_DEPTH = 2.5;
const BREAK_RECOVERY = 0.5;

/** The lens path, starting at `start` (the last observed price), then one price per forecast step. */
export function lensPath(band: ForecastBand, start: number, lens: ForecastLens, seed = 1): number[] {
  const horizon = band.p50.length;
  const path = [start];
  switch (lens) {
    case 'median':
      path.push(...band.p50);
      break;
    case 'bear':
      path.push(...band.p10);
      break;
    case 'bull':
      path.push(...band.p90);
      break;
    case 'fan': {
      const rng = seededRng(seed);
      let u = 0.5;
      for (let index = 0; index < horizon; index += 1) {
        // Mean-reverting quantile walk: persistent but never leaves the band.
        u = Math.min(0.98, Math.max(0.02, u + (0.5 - u) * 0.15 + (rng() - 0.5) * 0.35));
        path.push(inBand(band, index, u));
      }
      break;
    }
    case 'break': {
      const breakAt = Math.max(1, Math.floor(horizon / 3));
      for (let index = 0; index < horizon; index += 1) {
        const mid = at(band.p50, index);
        const low = at(band.p10, index);
        const floor = low - BREAK_DEPTH * (mid - low);
        if (index < breakAt) path.push(mid);
        else {
          const recovered = Math.min(1, (index - breakAt) / Math.max(1, horizon - breakAt)) * BREAK_RECOVERY;
          path.push(Math.max(start * 0.05, floor + (mid - floor) * recovered));
        }
      }
      break;
    }
  }
  return path.map((value) => Math.round(value * 100) / 100);
}

/** First tick (index in `path`) whose price is below the forecast's p10 by more than `margin` (0.03 = 3 %). */
export function firstBandBreach(path: readonly number[], band: ForecastBand, margin = 0.03): number | undefined {
  for (let tick = 1; tick < path.length; tick += 1) {
    const low = at(band.p10, tick - 1);
    const value = path[tick];
    if (value !== undefined && value < low * (1 - margin)) return tick;
  }
  return undefined;
}
