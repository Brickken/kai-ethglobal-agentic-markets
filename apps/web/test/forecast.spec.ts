import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { POST as postPreview } from '@/app/api/kai/forecasts/preview/route';
import { GET as getForecasts } from '@/app/api/kai/forecasts/route';
import { forecastChart, niceTicks, readingAt, SHOWN_HISTORY_HOURS } from '@/forecast/chart';
import { forecastListSchema, type ForecastPreview, type ForecastSnapshot } from '@/forecast/contracts';

const { access, origin } = vi.hoisted(() => {
  vi.stubEnv('KAI_AGENT_BASE_URL', 'http://127.0.0.1:8787');
  vi.stubEnv('KAI_RUN_API_TOKEN', 'test-token');
  return { access: vi.fn(), origin: vi.fn(() => true) };
});
vi.mock('server-only', () => ({}));
vi.mock('@/server/operator', () => ({ getOperatorAccess: access, isOperatorOrigin: origin }));

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const committed = (name: string) =>
  JSON.parse(readFileSync(new URL(`../../../packages/forecast/snapshots/${name}`, import.meta.url), 'utf8')) as Omit<
    ForecastSnapshot,
    'summary'
  >;
const timesfm: ForecastSnapshot = {
  ...committed('weth-timesfm-25.json'),
  summary: { lastPrice: 1331.18, medianChangePct: 10.7, bandWidthPct: 27.4 },
};
const list = {
  outlook: {
    chainTime: '2026-12-05T12:27:04.000Z',
    poolPrice: 1300,
    forecasts: [
      {
        id: timesfm.id,
        lastObserved: { price: 1331.18, at: '2026-12-05T12:26:59.000Z' },
        now: { hoursAhead: 0, p10: 1331.18, p50: 1331.18, p90: 1331.18, poolPricePosition: 'below-p10' },
        horizonEnd: { hoursAhead: 48, p10: 1256.28, p50: 1473.98, p90: 1660.83, medianVsPoolPct: 13.4 },
      },
    ],
  },
  snapshots: [timesfm],
};
const preview: ForecastPreview = {
  snapshotId: timesfm.id,
  lens: 'break',
  lensInfo: { title: 'Band break', summary: 'A gap below p10.' },
  sizing: 'tight',
  limits: { maxPerSwap: 600, maxCumulative: 15600 },
  path: Array.from({ length: 49 }, (_, index) => 1331 - index),
  steps: [
    { hoursAhead: 2, at: 'a', price: 1329, amountIn: 500, status: 'executed', reason: 'OK' },
    { hoursAhead: 4, at: 'b', price: 1100, amountIn: 4800, status: 'blocked', reason: 'OVER_TX_CAP' },
  ],
  executed: 1,
  blocked: 1,
};
const box = { width: 600, height: 200, padding: { top: 10, right: 10, bottom: 20, left: 50 } };

describe('forecast chart', () => {
  it('reads the agent forecast list, including committed snapshots', () => {
    expect(forecastListSchema.parse(list).snapshots[0]?.horizon).toBe(48);
  });

  it('places the last observation at 0 h and keeps every series inside the plot', () => {
    const chart = forecastChart(timesfm, box, { path: preview.path, poolPrice: 1300, nowHours: 0 });
    expect(chart.xDomain).toEqual([-SHOWN_HISTORY_HOURS, 48]);
    expect(chart.x(-SHOWN_HISTORY_HOURS)).toBe(50);
    expect(chart.x(48)).toBe(590);
    const [low, high] = chart.yDomain;
    for (const price of [...timesfm.p10, ...timesfm.p90, ...preview.path, 1300]) {
      expect(price).toBeGreaterThan(low);
      expect(price).toBeLessThan(high);
    }
    expect(chart.band.endsWith('Z')).toBe(true);
    expect(chart.lens?.startsWith(`M${chart.x(0)}`)).toBe(true);
    expect(chart.pool).toMatchObject({ x: chart.x(0), price: 1300 });
  });

  it('omits a pool price when the snapshot has no matching hour', () => {
    const chart = forecastChart(timesfm, box, { poolPrice: 1300 });
    expect(chart.pool).toBeNull();
    expect(
      forecastChart(timesfm, box, { poolPrice: 1300, nowHours: timesfm.horizon * timesfm.tickHours + 1 }).pool,
    ).toBeNull();
  });

  it('shows history before the snapshot, the band after it, and the replayed swap at its hour', () => {
    expect(readingAt(timesfm, -1.2)).toMatchObject({ kind: 'history', hours: -1, price: timesfm.history.at(-2) });
    expect(readingAt(timesfm, 4.1, preview)).toMatchObject({
      kind: 'forecast',
      hours: 4,
      p50: timesfm.p50[3],
      lensPrice: 1327,
      swap: { reason: 'OVER_TX_CAP' },
    });
    expect(readingAt(timesfm, 60)).toBeUndefined();
  });

  it('labels the price axis with round values', () => {
    expect(niceTicks(1213, 1712)).toEqual([1400, 1600]);
    expect(niceTicks(0, 10)).toEqual([0, 2.5, 5, 7.5, 10]);
  });
});

describe('forecast proxy', () => {
  const authorized = () => access.mockResolvedValue({ status: 'authorized' });
  const post = (body: unknown, type = 'application/json') =>
    postPreview(
      new Request('http://localhost:3000/api/kai/forecasts/preview', {
        method: 'POST',
        headers: { 'Content-Type': type, Origin: 'http://localhost:3000' },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      }),
    );

  it('requires an operator', async () => {
    access.mockResolvedValue({ status: 'signed-out' });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect((await getForecasts(new Request('http://localhost:3000/api/kai/forecasts'))).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reads the forecast list from the agent with its token', async () => {
    authorized();
    const fetchMock = vi.fn(async () => Response.json(list));
    vi.stubGlobal('fetch', fetchMock);
    const response = await getForecasts(new Request('http://localhost:3000/api/kai/forecasts'));
    expect(response.status).toBe(200);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('http://127.0.0.1:8787/forecasts');
    expect(((await response.json()) as typeof list).outlook.poolPrice).toBe(1300);
  });

  it('forwards only a valid preview request, from the dashboard origin', async () => {
    authorized();
    const fetchMock = vi.fn(async () => Response.json(preview));
    vi.stubGlobal('fetch', fetchMock);
    const valid = { snapshotId: timesfm.id, lens: 'break', sizing: 'tight' };

    expect((await post(valid, 'text/plain')).status).toBe(415);
    expect((await post({ ...valid, lens: 'moon' })).status).toBe(400);
    expect((await post('x'.repeat(2000))).status).toBe(413);
    origin.mockReturnValueOnce(false);
    expect((await post(valid)).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();

    const response = await post({ ...valid, limits: { maxPerSwap: 1e9 } });
    expect(response.status).toBe(200);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe('http://127.0.0.1:8787/forecasts/preview');
    // Unknown fields such as limits are dropped: the dashboard replays the suggested caps only.
    expect(JSON.parse(String(init.body))).toEqual(valid);
    expect(((await response.json()) as ForecastPreview).blocked).toBe(1);
  });

  it('maps agent failures to dashboard messages', async () => {
    authorized();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ error: 'forge: secret' }, { status: 503 })),
    );
    const response = await post({ snapshotId: timesfm.id, lens: 'median', sizing: 'tight' });
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain('secret');
  });
});
