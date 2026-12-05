// Shapes of the agent's forecast API (GET /forecasts, POST /forecasts/preview), as the dashboard reads them.
import { z } from 'zod';

export const FORECAST_LENSES = ['median', 'bear', 'bull', 'fan', 'break'] as const;
export type ForecastLens = (typeof FORECAST_LENSES)[number];
export const SIZING_POLICIES = ['tight', 'buffered'] as const;
export type SizingPolicy = (typeof SIZING_POLICIES)[number];

const price = z.number().finite();
const prices = z.array(price).max(2000);

const bandSchema = z.object({ hoursAhead: z.number(), p10: price, p50: price, p90: price });

export const forecastSnapshotSchema = z.object({
  id: z.string().max(80),
  asset: z.object({ symbol: z.string().max(16), quote: z.string().max(16) }),
  model: z.object({ name: z.string().max(40), detail: z.string().max(200), license: z.string().max(80) }),
  source: z.object({ description: z.string().max(40), chainId: z.number().int(), untilBlock: z.number().int() }),
  tickHours: z.number().positive(),
  history: prices,
  historyEnd: z.number().int(),
  horizon: z.number().int().positive().max(1000),
  p10: prices,
  p50: prices,
  p90: prices,
  summary: z.object({ lastPrice: price, medianChangePct: z.number(), bandWidthPct: z.number() }),
});

export const forecastListSchema = z.object({
  outlook: z.object({
    chainTime: z.string(),
    poolPrice: price.nullable(),
    forecasts: z.array(
      z.object({
        id: z.string().max(80),
        now: bandSchema
          .extend({ poolPricePosition: z.enum(['below-p10', 'inside', 'above-p90']).optional() })
          .nullable(),
        horizonEnd: bandSchema.extend({ medianVsPoolPct: z.number().optional() }).nullable(),
      }),
    ),
  }),
  snapshots: z.array(forecastSnapshotSchema).max(20),
});

export const forecastPreviewRequestSchema = z.object({
  snapshotId: z.string().min(1).max(80),
  lens: z.enum(FORECAST_LENSES),
  sizing: z.enum(SIZING_POLICIES),
});

export const forecastPreviewSchema = z.object({
  snapshotId: z.string(),
  lens: z.enum(FORECAST_LENSES),
  lensInfo: z.object({ title: z.string().max(80), summary: z.string().max(300) }),
  sizing: z.enum(SIZING_POLICIES),
  limits: z.object({ maxPerSwap: z.number(), maxCumulative: z.number() }),
  path: prices,
  steps: z
    .array(
      z.object({
        hoursAhead: z.number(),
        at: z.string(),
        price,
        amountIn: z.number(),
        status: z.enum(['executed', 'blocked']),
        reason: z.string().max(80),
      }),
    )
    .max(30),
  executed: z.number().int(),
  blocked: z.number().int(),
});

export type ForecastSnapshot = z.infer<typeof forecastSnapshotSchema>;
export type ForecastList = z.infer<typeof forecastListSchema>;
export type ForecastPreview = z.infer<typeof forecastPreviewSchema>;
