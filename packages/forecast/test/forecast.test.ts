import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  FORECAST_LENSES,
  ForecastError,
  baselineForecast,
  baselineForecaster,
  buildForecastSnapshot,
  createTimesfmForecaster,
  firstBandBreach,
  lensPath,
  readSnapshots,
  type HistorySource,
} from '../src/index.ts';

const prices = Array.from({ length: 200 }, (_, index) => 3000 * Math.exp(0.002 * Math.sin(index / 5) + index * 0.0002));
const source: HistorySource = {
  kind: 'chainlink',
  chainId: 1,
  feed: '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419',
  description: 'ETH / USD',
  untilBlock: 100,
  untilTime: 1_800_000_000,
  readAtBlock: 120,
  fromRound: '1',
  toRound: '200',
  rounds: 200,
};
const asset = { id: 'weth', symbol: 'WETH', name: 'Wrapped Ether', quote: 'USD' };

describe('baseline forecast', () => {
  it('widens the band with the horizon around a positive median', () => {
    const band = baselineForecast(prices, 24);
    expect(band.p50).toHaveLength(24);
    for (let step = 0; step < 24; step += 1) {
      expect(band.p10[step]).toBeLessThan(band.p50[step]!);
      expect(band.p90[step]).toBeGreaterThan(band.p50[step]!);
    }
    expect(band.p90[23]! - band.p10[23]!).toBeGreaterThan(band.p90[0]! - band.p10[0]!);
  });

  it('needs at least one price', () => {
    expect(() => baselineForecast([], 3)).toThrow();
  });
});

describe('lenses', () => {
  // A ±10 % band around a flat median, wide enough for the break lens to gap clearly below p10.
  const band = { p10: Array(30).fill(90), p50: Array(30).fill(100), p90: Array(30).fill(110) };
  const start = 100;

  it('start at the last price and cover the horizon', () => {
    for (const lens of FORECAST_LENSES) {
      const path = lensPath(band, start, lens);
      expect(path).toHaveLength(31);
      expect(path[0]).toBeCloseTo(start, 1);
    }
  });

  it('only the break lens leaves the band below p10', () => {
    expect(firstBandBreach(lensPath(band, start, 'median'), band)).toBeUndefined();
    expect(firstBandBreach(lensPath(band, start, 'fan', 7), band)).toBeUndefined();
    expect(firstBandBreach(lensPath(band, start, 'break'), band)).toBe(11);
  });

  it('repeats the same fan walk for the same seed', () => {
    expect(lensPath(band, start, 'fan', 3)).toEqual(lensPath(band, start, 'fan', 3));
    expect(lensPath(band, start, 'fan', 3)).not.toEqual(lensPath(band, start, 'fan', 4));
  });
});

describe('TimesFM forecaster', () => {
  const answer = (body: unknown, status = 200) =>
    vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  const band = { p10: [1, 2], p50: [2, 3], p90: [3, 4] };

  it('refuses a sidecar that is not on loopback', async () => {
    const send = answer({});
    const forecaster = createTimesfmForecaster({ url: 'https://timesfm.example.com', fetch: send });
    await expect(forecaster.forecast({ history: prices, horizon: 2 })).rejects.toMatchObject({
      code: 'TIMESFM_URL_NOT_LOCAL',
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('returns the quantile band and the checkpoint', async () => {
    const send = answer({
      model: 'timesfm-2.5',
      checkpoint: 'google/timesfm-2.5-200m-pytorch',
      license: 'Apache-2.0',
      ...band,
    });
    const result = await createTimesfmForecaster({ fetch: send }).forecast({ history: prices, horizon: 2 });
    expect(result).toEqual({ ...band, detail: 'google/timesfm-2.5-200m-pytorch', license: 'Apache-2.0' });
    expect(send).toHaveBeenCalledWith('http://127.0.0.1:4811/forecast', expect.objectContaining({ method: 'POST' }));
  });

  it('rejects wrong lengths, HTTP errors and an unreachable sidecar', async () => {
    const short = answer({ model: 'timesfm-2.5', checkpoint: 'c', license: 'Apache-2.0', ...band });
    await expect(
      createTimesfmForecaster({ fetch: short }).forecast({ history: prices, horizon: 3 }),
    ).rejects.toMatchObject({
      code: 'TIMESFM_BAD_RESPONSE',
    });
    const failing = answer({ error: 'boom' }, 500);
    await expect(
      createTimesfmForecaster({ fetch: failing }).forecast({ history: prices, horizon: 2 }),
    ).rejects.toMatchObject({
      code: 'TIMESFM_HTTP_ERROR',
    });
    const down = vi.fn(async () => {
      throw new Error('connect ECONNREFUSED');
    }) as unknown as typeof fetch;
    const error = await createTimesfmForecaster({ fetch: down })
      .forecast({ history: prices, horizon: 2 })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ForecastError);
    expect((error as ForecastError).message).toContain('pnpm forecast:serve');
  });
});

describe('forecast snapshots', () => {
  it('builds a valid snapshot with ordered quantiles and the history source', async () => {
    const crossing = {
      model: 'baseline' as const,
      forecast: async () => ({ p10: [10, 20], p50: [15, 15], p90: [12, 30], detail: 'test', license: 'test' }),
    };
    const snapshot = await buildForecastSnapshot(crossing, {
      asset,
      source,
      tickHours: 1,
      closes: prices,
      horizon: 2,
      createdAt: '2026-12-05T00:00:00.000Z',
    });
    expect(snapshot.id).toBe('weth-baseline');
    expect(snapshot.p10).toEqual([10, 15]);
    expect(snapshot.p90).toEqual([15, 30]);
    expect(snapshot.history).toHaveLength(168);
    expect(snapshot.historyEnd).toBe(source.untilTime);
    expect(snapshot.source).toEqual(source);
  });

  it('refuses short histories', async () => {
    await expect(
      buildForecastSnapshot(baselineForecaster, {
        asset,
        source,
        tickHours: 1,
        closes: prices.slice(0, 10),
        horizon: 2,
        createdAt: 'now',
      }),
    ).rejects.toThrow('at least 30');
  });

  it('reads committed snapshots and reports invalid ones', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kai-forecast-'));
    const snapshot = await buildForecastSnapshot(baselineForecaster, {
      asset,
      source,
      tickHours: 1,
      closes: prices,
      horizon: 4,
      createdAt: 'now',
    });
    writeFileSync(join(dir, 'weth-baseline.json'), JSON.stringify(snapshot));
    expect(readSnapshots(dir)).toEqual([snapshot]);
    writeFileSync(join(dir, 'broken.json'), JSON.stringify({ ...snapshot, p50: [] }));
    expect(() => readSnapshots(dir)).toThrow('broken.json');
  });

  it('every committed snapshot is valid and comes from the Chainlink ETH / USD feed', () => {
    const snapshots = readSnapshots();
    expect(snapshots.length).toBeGreaterThan(0);
    for (const snapshot of snapshots) {
      expect(snapshot.source.description).toBe('ETH / USD');
      expect(snapshot.source.chainId).toBe(1);
    }
  });
});
