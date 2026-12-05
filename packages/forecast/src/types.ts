// Forecast snapshots: a model's quantile forecast for one asset, frozen to JSON before anything uses it.
// The agent and the dashboard never call a model: they read snapshots, so runs stay deterministic and offline.
// Ported from timeline-sim-next (src/domain/forecast/types.ts), with real on-chain history instead of samples.
import { z } from 'zod';

/**
 * Forecast models Kai can call. `baseline` is the built-in statistical model (no dependencies). Only TimesFM 2.5 is
 * supported: its weights are Apache-2.0, while TimesFM 3.0 weights are non-commercial.
 */
export const FORECAST_MODELS = ['baseline', 'timesfm-2.5'] as const;
export type ForecastModel = (typeof FORECAST_MODELS)[number];

const price = z.number().finite().positive();
const series = z.array(price).min(1).max(2048);
const address = z.string().regex(/^0x[\da-fA-F]{40}$/);
const unixSeconds = z.number().int().nonnegative();

/** Where the history came from: a Chainlink feed read on-chain, cut at a pinned block (the fork block). */
export const historySourceSchema = z.object({
  kind: z.literal('chainlink'),
  chainId: z.number().int(),
  /** Chainlink aggregator proxy, e.g. ETH / USD. */
  feed: address,
  description: z.string().max(60),
  /** Block whose timestamp ends the history (the fork block); rounds updated after it are left out. */
  untilBlock: z.number().int().nonnegative(),
  untilTime: unixSeconds,
  /** Block the rounds were read at. Rounds never change once written, so any later block returns the same data. */
  readAtBlock: z.number().int().nonnegative(),
  /** Oldest and newest round used (proxy round ids, as decimal strings). */
  fromRound: z.string().regex(/^\d+$/),
  toRound: z.string().regex(/^\d+$/),
  rounds: z.number().int().positive(),
});
export type HistorySource = z.infer<typeof historySourceSchema>;

export const forecastSnapshotSchema = z
  .object({
    version: z.literal(1),
    id: z
      .string()
      .regex(/^[a-z0-9-]+$/)
      .max(60),
    asset: z.object({
      id: z
        .string()
        .regex(/^[a-z0-9-]+$/)
        .max(40),
      symbol: z.string().max(12),
      name: z.string().max(80),
      /** Quote currency of every price in the snapshot, e.g. USD. */
      quote: z.string().max(12),
    }),
    model: z.object({ name: z.enum(FORECAST_MODELS), detail: z.string().max(120), license: z.string().max(60) }),
    source: historySourceSchema,
    createdAt: z.string().max(40),
    /** Hours between points, for history and forecast alike. */
    tickHours: z
      .number()
      .int()
      .min(1)
      .max(24 * 7),
    /** Observed prices on the tick grid (oldest first); the last one is the price at `source.untilTime`. */
    history: series,
    /** Unix time of the last history point; point i sits at `historyEnd - (history.length - 1 - i) * tickHours`. */
    historyEnd: unixSeconds,
    horizon: z.number().int().min(2).max(256),
    p10: series,
    p50: series,
    p90: series,
  })
  .refine((snapshot) => [snapshot.p10, snapshot.p50, snapshot.p90].every((band) => band.length === snapshot.horizon), {
    message: 'p10, p50 and p90 must each have `horizon` points',
  });

export type ForecastSnapshot = z.infer<typeof forecastSnapshotSchema>;

export interface ForecastBand {
  p10: number[];
  p50: number[];
  p90: number[];
}
