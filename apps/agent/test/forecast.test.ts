import { readSnapshots, type ForecastSnapshot } from '@kai/forecast';
import { transferPreviewSchema, TransferReplayError, type TransferPreview, type TransferTimeline } from '@kai/sim';
import { describe, expect, it, vi } from 'vitest';
import type { Address } from 'viem';
import { uniswapSwapInstructions } from '../src/agent/skills/uniswapSwap.ts';
import { createKaiTools, type ToolDeps } from '../src/agent/tools.ts';
import { createApp, type AppDeps, type AppStatus } from '../src/api/server.ts';
import { EventBus } from '../src/events/bus.ts';
import { forecastOutlook, swapPreviewInput } from '../src/forecast/outlook.ts';

const runApiToken = 'test-fixture-token-for-local-api-only';
const auth = { Authorization: `Bearer ${runApiToken}` };
const router: Address = '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45';
const status: AppStatus = {
  chainId: 31337,
  agent: '0x00000000000000000000000000000000000000a1',
  principal: '0x00000000000000000000000000000000000000b2',
  model: 'test',
  registry: undefined,
  tokens: {},
  enforcementDemo: false,
  disabledReason: undefined,
};
const snapshots = readSnapshots();
const timesfm = snapshots.find((snapshot) => snapshot.model.name === 'timesfm-2.5')!;
/** Two hours into the forecast. */
const live = { chainTime: timesfm.historyEnd + 2 * 3600, poolPrice: 1_000 };

/** A replay that executes every swap up to the per-transaction cap and blocks the rest, like RAMS would. */
function fakeReplay() {
  return vi.fn(async (preview: TransferPreview): Promise<TransferTimeline> => {
    const cap = preview.limits.maxPerTransaction ?? 2n ** 255n;
    return {
      source: 'sim',
      goal: preview.goal,
      fork: null,
      steps: preview.steps.map((step) => ({
        afterSeconds: step.afterSeconds,
        recipient: step.recipient,
        amount: step.amount.toString(),
        status: step.amount <= cap ? 'executed' : 'blocked',
        reason: step.amount <= cap ? 'OK' : 'OVER_TX_CAP',
        available: null,
        cumulativeUsed: '0',
        balance: '0',
      })),
    };
  });
}

function app(overrides: Partial<AppDeps> = {}) {
  return createApp({
    bus: new EventBus(),
    runs: undefined,
    mandate: undefined,
    status,
    corsOrigin: 'http://localhost:3000',
    runApiToken,
    forecasts: { snapshots: () => snapshots, live: async () => live, previewRecipient: router },
    replayTransfers: fakeReplay(),
    ...overrides,
  });
}

const postPreview = (body: unknown) => ({
  method: 'POST',
  headers: { ...auth, 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

describe('forecast outlook', () => {
  it('places the live pool price in each committed band', () => {
    const outlook = forecastOutlook(snapshots, live);
    expect(outlook.poolPrice).toBe(1000);
    const entry = outlook.forecasts.find((forecast) => forecast.id === timesfm.id)!;
    expect(entry.source).toContain('ETH / USD Chainlink rounds up to block');
    expect(entry.now).toMatchObject({ hoursAhead: 2, poolPricePosition: 'below-p10' });
    expect(entry.horizonEnd).toMatchObject({ hoursAhead: timesfm.horizon });
  });

  it('reports no band once the horizon has passed, and no position without a pool price', () => {
    const late = forecastOutlook(snapshots, { chainTime: timesfm.historyEnd + 10 * 24 * 3600 });
    expect(late.poolPrice).toBeNull();
    expect(late.forecasts.every((forecast) => forecast.now === null)).toBe(true);
    const before = forecastOutlook([timesfm], { ...live, chainTime: timesfm.historyEnd - 1 });
    expect(before.forecasts[0]?.now).toBeNull();
    const after = forecastOutlook([timesfm], {
      ...live,
      chainTime: timesfm.historyEnd + timesfm.horizon * timesfm.tickHours * 3600 + 1,
    });
    expect(after.forecasts[0]?.now).toBeNull();
  });
});

describe('forecast swap preview input', () => {
  it('is a valid RAMS transfer preview with the suggested caps', () => {
    for (const snapshot of snapshots) {
      const { preview, limits } = swapPreviewInput({ snapshot, lens: 'break', sizing: 'buffered', recipient: router });
      const parsed = transferPreviewSchema.parse(preview);
      expect(parsed.limits.maxPerTransaction).toBe(BigInt(limits.maxPerSwap) * 10n ** 6n);
      expect(parsed.limits.maxCumulative).toBe(BigInt(limits.maxCumulative) * 10n ** 6n);
      expect(parsed.steps.every((step) => step.recipient === router)).toBe(true);
    }
  });

  it('replays explicit limits when given', () => {
    const limits = { maxPerSwap: 5000, maxCumulative: 20_000 };
    expect(
      swapPreviewInput({ snapshot: timesfm, lens: 'median', sizing: 'tight', recipient: router, limits }).limits,
    ).toBe(limits);
  });
});

describe('forecast API', () => {
  it('lists the snapshots with a summary and the live outlook', async () => {
    const server = app();
    expect((await server.request('/forecasts')).status).toBe(401);
    const response = await server.request('/forecasts', { headers: auth });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      outlook: { poolPrice: number };
      snapshots: Array<ForecastSnapshot & { summary: { lastPrice: number } }>;
    };
    expect(body.outlook.poolPrice).toBe(1000);
    expect(body.snapshots.map((snapshot) => snapshot.id)).toEqual(snapshots.map((snapshot) => snapshot.id));
    expect(body.snapshots[0]!.summary.lastPrice).toBe(snapshots[0]!.history.at(-1));
  });

  it('replays a lens on RAMS and returns each swap with its outcome', async () => {
    const replay = fakeReplay();
    const server = app({ replayTransfers: replay });
    const response = await server.request(
      '/forecasts/preview',
      postPreview({ snapshotId: timesfm.id, lens: 'break', sizing: 'tight' }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      limits: { maxPerSwap: number };
      steps: Array<{ amountIn: number; status: string; reason: string }>;
      executed: number;
      blocked: number;
    };
    expect(replay).toHaveBeenCalledOnce();
    expect(body.steps.length).toBe(body.executed + body.blocked);
    for (const step of body.steps) {
      expect(step.reason).toBe(step.amountIn <= body.limits.maxPerSwap ? 'OK' : 'OVER_TX_CAP');
    }
    expect(body.blocked).toBeGreaterThan(0);
  });

  it('validates the request and reports missing pieces', async () => {
    const server = app();
    expect(
      (await server.request('/forecasts/preview', postPreview({ snapshotId: timesfm.id, lens: 'moon' }))).status,
    ).toBe(400);
    expect(
      (await server.request('/forecasts/preview', postPreview({ snapshotId: 'nope', lens: 'median' }))).status,
    ).toBe(404);
    const noSim = app({ replayTransfers: undefined });
    expect(
      (await noSim.request('/forecasts/preview', postPreview({ snapshotId: timesfm.id, lens: 'median' }))).status,
    ).toBe(503);
    const noForecasts = app({ forecasts: undefined });
    expect((await noForecasts.request('/forecasts', { headers: auth })).status).toBe(503);
  });

  it('hides simulator failures behind a generic error', async () => {
    const failing = vi.fn(async () => {
      throw new TransferReplayError('forge', new Error('secret rpc url'));
    });
    const response = await app({ replayTransfers: failing }).request(
      '/forecasts/preview',
      postPreview({ snapshotId: timesfm.id, lens: 'median' }),
    );
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain('secret');
  });
});

describe('get_forecast tool', () => {
  const swap = {
    router,
    quoter: '0x61fFE014bA17989E743c5F6cB21bF9697530B21e',
    tokenIn: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
    tokenOut: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
    fee: 500,
    slippageBps: 50,
  } as const;
  const deps = (forecastOutlookFn?: ToolDeps['forecastOutlook']) =>
    ({
      chainId: 31337,
      agent: status.agent,
      principal: status.principal,
      executor: status.principal,
      bus: new EventBus(),
      uniswapSwap: swap,
      quoteSwap: async () => 1n,
      forecastOutlook: forecastOutlookFn,
    }) as unknown as ToolDeps;

  it('is offered to the swap skill only when forecasts exist, and returns the outlook', async () => {
    expect(createKaiTools(deps(), 'run').map((tool) => tool.name)).not.toContain('get_forecast');
    const tools = createKaiTools(
      deps(async () => forecastOutlook(snapshots, live)),
      'run',
    );
    expect(tools.map((tool) => tool.name)).toEqual(['get_mandate', 'get_balances', 'get_forecast', 'swap_exact_input']);
    const result = await tools.find((tool) => tool.name === 'get_forecast')!.run({});
    expect(result).toContain('"poolPricePosition":"below-p10"');
    expect(result).toContain('never exceed the swap mandate');
  });

  it('tells the model to read the forecast before sizing a swap', () => {
    expect(uniswapSwapInstructions(swap, { forecasts: true })).toContain('Call get_forecast before sizing a swap');
    expect(uniswapSwapInstructions(swap)).not.toContain('get_forecast');
  });
});
