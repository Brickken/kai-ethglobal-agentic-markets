// Ties a forecast to the Uniswap Swap skill: where the live pool price sits in the forecast band, the swaps a
// "buy the dip" plan would make along a lens, and swap-mandate limits sized from the forecast.
// Adapted from timeline-sim-next (src/domain/forecast/forecastPresets.ts) for USDC -> WETH swaps.
import { lensPath, type ForecastLens } from './lenses.ts';
import type { ForecastSnapshot } from './types.ts';

export interface BandPoint {
  /** Hours after the last observed price (0 = the last observation itself). */
  hoursAhead: number;
  p10: number;
  p50: number;
  p90: number;
}

/**
 * The forecast band at `unixTime`: the last observation before the forecast starts, the nearest forecast step inside
 * it, or `undefined` once the horizon has passed.
 */
export function bandAt(snapshot: ForecastSnapshot, unixTime: number): BandPoint | undefined {
  const step = Math.round((unixTime - snapshot.historyEnd) / (snapshot.tickHours * 3600));
  if (step > snapshot.horizon) return undefined;
  if (step <= 0) {
    const last = snapshot.history.at(-1) ?? 0;
    return { hoursAhead: 0, p10: last, p50: last, p90: last };
  }
  const index = step - 1;
  return {
    hoursAhead: step * snapshot.tickHours,
    p10: snapshot.p10[index] ?? 0,
    p50: snapshot.p50[index] ?? 0,
    p90: snapshot.p90[index] ?? 0,
  };
}

export type BandPosition = 'below-p10' | 'inside' | 'above-p90';

export function bandPosition(price: number, band: Pick<BandPoint, 'p10' | 'p90'>): BandPosition {
  if (price < band.p10) return 'below-p10';
  if (price > band.p90) return 'above-p90';
  return 'inside';
}

export const SIZING_POLICIES = ['tight', 'buffered'] as const;
export type SizingPolicy = (typeof SIZING_POLICIES)[number];

export interface DipBuyingStrategy {
  /** USDC spent on WETH at every step. */
  baseAmount: number;
  /** Extra USDC per 1 % the price sits below the starting price. */
  perPctDrop: number;
}

export const DEFAULT_STRATEGY: DipBuyingStrategy = { baseAmount: 500, perPctDrop: 250 };
/** Preview limit of the RAMS simulator (packages/sim): at most 30 steps. */
export const MAX_PLAN_STEPS = 24;

export interface PlannedSwap {
  /** Index in the lens path (0 = the last observed price). */
  tick: number;
  hoursAhead: number;
  /** ETH price in USD on the lens path at this step. */
  price: number;
  /** USDC to swap for WETH, whole units. */
  amountIn: number;
}

/**
 * Swaps a dip-buying agent would make along a lens: `baseAmount` at every sampled step, plus `perPctDrop` for each
 * percent below the starting price. Steps are spread evenly over the horizon, at most `MAX_PLAN_STEPS` of them.
 */
export function planSwaps(
  snapshot: ForecastSnapshot,
  lens: ForecastLens,
  strategy: DipBuyingStrategy = DEFAULT_STRATEGY,
): { path: number[]; swaps: PlannedSwap[] } {
  const start = snapshot.history.at(-1) ?? snapshot.p50[0] ?? 1;
  const path = lensPath(snapshot, start, lens, snapshot.horizon * 31 + snapshot.id.length);
  const every = Math.max(1, Math.ceil(snapshot.horizon / MAX_PLAN_STEPS));
  const swaps: PlannedSwap[] = [];
  for (let tick = every; tick < path.length; tick += every) {
    const price = path[tick] ?? start;
    const dropPct = Math.max(0, ((start - price) / start) * 100);
    swaps.push({
      tick,
      hoursAhead: tick * snapshot.tickHours,
      price,
      amountIn: Math.round(strategy.baseAmount + strategy.perPctDrop * dropPct),
    });
  }
  return { path, swaps };
}

export interface SwapLimits {
  /** Per-swap cap on the sell token (USDC), whole units. */
  maxPerSwap: number;
  /** Cumulative cap on the sell token (USDC) over the horizon, whole units. */
  maxCumulative: number;
}

/** Rounds up to a multiple of `step`, ignoring floating-point dust (3000 × 1.1 is 3300, not 3400). */
const roundUp = (value: number, step = 100) => Math.ceil(value / step - 1e-9) * step;

/**
 * Swap-mandate limits sized so the median future passes with headroom: per-swap cap 20 % over the largest median swap
 * (buffered: also 10 % over the largest bear-band swap), cumulative cap 30 % over the median total.
 */
export function suggestSwapLimits(
  snapshot: ForecastSnapshot,
  sizing: SizingPolicy = 'tight',
  strategy: DipBuyingStrategy = DEFAULT_STRATEGY,
): SwapLimits {
  const median = planSwaps(snapshot, 'median', strategy).swaps.map((swap) => swap.amountIn);
  const largest = Math.max(...median);
  const total = median.reduce((sum, amount) => sum + amount, 0);
  const bearLargest = Math.max(...planSwaps(snapshot, 'bear', strategy).swaps.map((swap) => swap.amountIn));
  return {
    maxPerSwap: roundUp(sizing === 'buffered' ? Math.max(largest * 1.2, bearLargest * 1.1) : largest * 1.2),
    maxCumulative: roundUp(total * 1.3),
  };
}
