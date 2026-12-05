import { describe, expect, it } from 'vitest';
import {
  MAX_PLAN_STEPS,
  bandAt,
  bandPosition,
  planSwaps,
  readSnapshots,
  suggestSwapLimits,
  type ForecastSnapshot,
} from '../src/index.ts';

const HOUR = 3600;
/** A flat median at 100 with a ±10 % band over 48 hourly steps. */
const snapshot: ForecastSnapshot = {
  version: 1,
  id: 'weth-test',
  asset: { id: 'weth', symbol: 'WETH', name: 'Wrapped Ether', quote: 'USD' },
  model: { name: 'baseline', detail: 'test', license: 'test' },
  source: {
    kind: 'chainlink',
    chainId: 1,
    feed: '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419',
    description: 'ETH / USD',
    untilBlock: 1,
    untilTime: 1_000_000,
    readAtBlock: 2,
    fromRound: '1',
    toRound: '2',
    rounds: 2,
  },
  createdAt: 'test',
  tickHours: 1,
  history: Array(40).fill(100),
  historyEnd: 1_000_000,
  horizon: 48,
  p10: Array(48).fill(90),
  p50: Array(48).fill(100),
  p90: Array(48).fill(110),
};

describe('forecast band at a time', () => {
  it('uses the last observation before the forecast and the nearest step inside it', () => {
    expect(bandAt(snapshot, 999_000)).toEqual({ hoursAhead: 0, p10: 100, p50: 100, p90: 100 });
    expect(bandAt(snapshot, 1_000_000 + 3 * HOUR + 600)).toEqual({ hoursAhead: 3, p10: 90, p50: 100, p90: 110 });
    expect(bandAt(snapshot, 1_000_000 + 48 * HOUR)).toMatchObject({ hoursAhead: 48 });
    expect(bandAt(snapshot, 1_000_000 + 49 * HOUR)).toBeUndefined();
  });

  it('places a price below, inside or above the band', () => {
    expect(bandPosition(89, { p10: 90, p90: 110 })).toBe('below-p10');
    expect(bandPosition(100, { p10: 90, p90: 110 })).toBe('inside');
    expect(bandPosition(111, { p10: 90, p90: 110 })).toBe('above-p90');
  });
});

describe('dip-buying swap plan', () => {
  it('buys the base amount on the median and more on the way down', () => {
    const median = planSwaps(snapshot, 'median');
    expect(median.swaps).toHaveLength(MAX_PLAN_STEPS);
    expect(median.swaps.every((swap) => swap.amountIn === 500)).toBe(true);
    expect(median.swaps[0]).toMatchObject({ tick: 2, hoursAhead: 2 });

    const bear = planSwaps(snapshot, 'bear');
    // 10 % below the start: 500 + 10 × 250.
    expect(bear.swaps.every((swap) => swap.amountIn === 3000)).toBe(true);

    const crash = planSwaps(snapshot, 'break');
    expect(Math.max(...crash.swaps.map((swap) => swap.amountIn))).toBeGreaterThan(3000);
  });

  it('sizes tight limits on the median and buffered ones to cover the bear band', () => {
    expect(suggestSwapLimits(snapshot, 'tight')).toEqual({ maxPerSwap: 600, maxCumulative: 15_600 });
    expect(suggestSwapLimits(snapshot, 'buffered')).toEqual({ maxPerSwap: 3300, maxCumulative: 15_600 });
  });

  it('plans within the simulator limits for every committed snapshot', () => {
    for (const committed of readSnapshots()) {
      const { swaps, path } = planSwaps(committed, 'fan');
      expect(swaps.length).toBeLessThanOrEqual(30);
      expect(path).toHaveLength(committed.horizon + 1);
      expect(swaps.every((swap) => swap.amountIn > 0)).toBe(true);
    }
  });
});
