// Forecast views for the agent and the dashboard: committed snapshots compared with the live pool price, and a
// RAMS replay of the swaps a forecast lens implies. Forecasts are scenario inputs; the mandate still decides.
import {
  LENS_INFO,
  bandAt,
  bandPosition,
  planSwaps,
  suggestSwapLimits,
  type ForecastLens,
  type ForecastSnapshot,
  type SizingPolicy,
  type SwapLimits,
} from '@kai/forecast';
import type { TransferTimeline } from '@kai/sim';
import type { Address } from 'viem';

export interface LiveMarket {
  /** Unix seconds of the chain's latest block (on a fork it starts at the fork block). */
  chainTime: number;
  /** ETH price in USD from the Uniswap pool the swap skill trades in, when there is one. */
  poolPrice?: number | undefined;
}

const pct = (value: number, base: number) => Math.round(((value - base) / base) * 1000) / 10;
const usd = (value: number) => Math.round(value * 100) / 100;

export function snapshotSummary(snapshot: ForecastSnapshot) {
  const last = snapshot.history.at(-1) ?? 0;
  const end = snapshot.p50.at(-1) ?? last;
  return {
    lastPrice: last,
    medianChangePct: pct(end, last),
    bandWidthPct: Math.round((((snapshot.p90.at(-1) ?? end) - (snapshot.p10.at(-1) ?? end)) / end) * 1000) / 10,
  };
}

/** Where the live pool price sits in each snapshot's band right now. Small enough for a tool result. */
export function forecastOutlook(snapshots: readonly ForecastSnapshot[], live: LiveMarket) {
  return {
    chainTime: new Date(live.chainTime * 1000).toISOString(),
    poolPrice: live.poolPrice === undefined ? null : usd(live.poolPrice),
    forecasts: snapshots.map((snapshot) => {
      const horizonEnd = snapshot.historyEnd + snapshot.horizon * snapshot.tickHours * 3600;
      const hasCurrentBand = live.chainTime >= snapshot.historyEnd && live.chainTime <= horizonEnd;
      const now = hasCurrentBand ? bandAt(snapshot, live.chainTime) : undefined;
      const end = bandAt(snapshot, horizonEnd);
      return {
        id: snapshot.id,
        asset: `${snapshot.asset.symbol}/${snapshot.asset.quote}`,
        model: snapshot.model.name,
        source: `${snapshot.source.description} Chainlink rounds up to block ${snapshot.source.untilBlock}`,
        lastObserved: {
          price: snapshot.history.at(-1) ?? null,
          at: new Date(snapshot.historyEnd * 1000).toISOString(),
        },
        now: now
          ? {
              hoursAhead: now.hoursAhead,
              p10: usd(now.p10),
              p50: usd(now.p50),
              p90: usd(now.p90),
              ...(live.poolPrice === undefined ? {} : { poolPricePosition: bandPosition(live.poolPrice, now) }),
            }
          : null,
        horizonEnd: end
          ? {
              hoursAhead: end.hoursAhead,
              p10: usd(end.p10),
              p50: usd(end.p50),
              p90: usd(end.p90),
              ...(live.poolPrice === undefined ? {} : { medianVsPoolPct: pct(end.p50, live.poolPrice) }),
            }
          : null,
      };
    }),
  };
}

/** Preview limits of the RAMS simulator: whole USDC are sent in 6-decimal base units. */
const USDC_DECIMALS = 6n;
const toBase = (amount: number) => (BigInt(Math.round(amount)) * 10n ** USDC_DECIMALS).toString();
/** USDC the simulated executor starts with: enough that only the mandate can block a swap. */
const PREVIEW_BALANCE = 10_000_000;

export interface SwapPreviewRequest {
  snapshot: ForecastSnapshot;
  lens: ForecastLens;
  sizing: SizingPolicy;
  /** Recipient of the replayed outflows: the router the swap mandate allows. */
  recipient: Address;
  /** Limits to replay with; defaults to the ones suggested from the forecast with `sizing`. */
  limits?: SwapLimits | undefined;
}

/**
 * The swaps a dip-buying agent would make along `lens`, as a transfer preview for the RAMS simulator: each swap is a
 * USDC outflow to the router, under a mandate with the per-swap and cumulative caps.
 */
export function swapPreviewInput(request: SwapPreviewRequest) {
  const { snapshot, lens, sizing, recipient } = request;
  const limits = request.limits ?? suggestSwapLimits(snapshot, sizing);
  const plan = planSwaps(snapshot, lens);
  const hour = snapshot.tickHours * 3600;
  const preview = {
    goal: `Buy WETH with USDC along the ${LENS_INFO[lens].title.toLowerCase()} of ${snapshot.id}.`,
    allowedRecipient: recipient,
    initialBalance: toBase(PREVIEW_BALANCE),
    limits: {
      validForSeconds: (snapshot.horizon + 1) * hour,
      maxPerTransaction: toBase(limits.maxPerSwap),
      maxCumulative: toBase(limits.maxCumulative),
      bucket: null,
    },
    steps: plan.swaps.map((swap) => ({
      afterSeconds: swap.tick * hour,
      recipient,
      amount: toBase(swap.amountIn),
    })),
  };
  return { preview, plan, limits };
}

/** Joins the RAMS replay back onto the plan: one entry per swap with its price and outcome. */
export function swapPreviewResult(
  request: SwapPreviewRequest,
  input: ReturnType<typeof swapPreviewInput>,
  timeline: TransferTimeline,
) {
  const { snapshot, lens, sizing } = request;
  const steps = input.plan.swaps.map((swap, index) => {
    const outcome = timeline.steps[index];
    return {
      hoursAhead: swap.hoursAhead,
      at: new Date((snapshot.historyEnd + swap.hoursAhead * 3600) * 1000).toISOString(),
      price: swap.price,
      amountIn: swap.amountIn,
      status: outcome?.status ?? 'blocked',
      reason: outcome?.reason ?? 'UNKNOWN',
    };
  });
  return {
    snapshotId: snapshot.id,
    model: snapshot.model.name,
    lens,
    lensInfo: LENS_INFO[lens],
    sizing,
    limits: input.limits,
    path: input.plan.path,
    steps,
    executed: steps.filter((step) => step.status === 'executed').length,
    blocked: steps.filter((step) => step.status === 'blocked').length,
  };
}
