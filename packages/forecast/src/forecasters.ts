// Forecast models behind one interface: the built-in baseline, and TimesFM 2.5 running locally
// (tools/timesfm/server.py). Ported from timeline-sim-next (src/infrastructure/forecast/*Forecaster.ts).
import { z } from 'zod';
import { baselineForecast } from './baseline.ts';
import type { ForecastBand, ForecastModel } from './types.ts';

export interface ForecastRequest {
  /** Observed prices, oldest first. */
  history: readonly number[];
  horizon: number;
}

export interface ForecastResult extends ForecastBand {
  /** Human detail, e.g. the checkpoint id or "log-normal, 120 returns". */
  detail: string;
  license: string;
}

export interface Forecaster {
  readonly model: ForecastModel;
  forecast(request: ForecastRequest): Promise<ForecastResult>;
}

export type ForecastErrorCode =
  'TIMESFM_URL_NOT_LOCAL' | 'TIMESFM_UNREACHABLE' | 'TIMESFM_HTTP_ERROR' | 'TIMESFM_BAD_RESPONSE';

export class ForecastError extends Error {
  constructor(
    readonly code: ForecastErrorCode,
    message: string,
  ) {
    super(`${code}: ${message}`);
  }
}

export const baselineForecaster: Forecaster = {
  model: 'baseline',
  forecast: async ({ history, horizon }) => ({
    ...baselineForecast(history, horizon),
    detail: 'log-normal walk on the last 120 log returns',
    license: 'Kai (built-in)',
  }),
};

export const DEFAULT_TIMESFM_URL = 'http://127.0.0.1:4811';
const TIMEOUT_MS = 120_000;

const timesfmResponseSchema = z.object({
  model: z.literal('timesfm-2.5'),
  checkpoint: z.string().max(120),
  license: z.string().max(60),
  p10: z.array(z.number().finite()),
  p50: z.array(z.number().finite()),
  p90: z.array(z.number().finite()),
});

export function isLoopbackUrl(url: string) {
  try {
    return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** TimesFM 2.5 on the local sidecar. Refuses any non-loopback URL: price history never leaves the machine. */
export function createTimesfmForecaster(options: { url?: string; fetch?: typeof fetch } = {}): Forecaster {
  const url = options.url ?? DEFAULT_TIMESFM_URL;
  const send = options.fetch ?? fetch;
  return {
    model: 'timesfm-2.5',
    forecast: async ({ history, horizon }) => {
      if (!isLoopbackUrl(url))
        throw new ForecastError('TIMESFM_URL_NOT_LOCAL', 'the TimesFM sidecar must run on loopback');
      let response: Response;
      try {
        response = await send(`${url}/forecast`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: 'timesfm-2.5', history, horizon }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (error) {
        throw new ForecastError(
          'TIMESFM_UNREACHABLE',
          `${(error as Error).message}. Start it with: pnpm forecast:serve`,
        );
      }
      if (!response.ok) {
        throw new ForecastError('TIMESFM_HTTP_ERROR', `${response.status} ${(await response.text()).slice(0, 300)}`);
      }
      const parsed = timesfmResponseSchema.safeParse(await response.json());
      if (!parsed.success) throw new ForecastError('TIMESFM_BAD_RESPONSE', parsed.error.message);
      const { p10, p50, p90, checkpoint, license } = parsed.data;
      if ([p10, p50, p90].some((band) => band.length !== horizon)) {
        throw new ForecastError('TIMESFM_BAD_RESPONSE', 'band length differs from the horizon');
      }
      return { p10, p50, p90, detail: checkpoint, license };
    },
  };
}
