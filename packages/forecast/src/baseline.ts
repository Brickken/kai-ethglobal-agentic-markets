// Baseline forecaster: log-normal random walk fitted to recent log returns. No dependencies, runs anywhere.
// It is the yardstick TimesFM has to beat, and the fallback when no model server is running.
// Ported from timeline-sim-next (src/domain/forecast/baseline.ts).
import type { ForecastBand } from './types.ts';

/** z-score of the 90th percentile of a standard normal. */
const Z90 = 1.2815515655446004;
/** Drift is shrunk toward zero: short histories overfit trends. */
const DRIFT_SHRINK = 0.5;
const LOOKBACK = 120;

export function logReturns(closes: readonly number[]): number[] {
  const returns: number[] = [];
  for (let index = 1; index < closes.length; index += 1) {
    const previous = closes[index - 1];
    const current = closes[index];
    if (previous && current) returns.push(Math.log(current / previous));
  }
  return returns;
}

const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);

const stdev = (values: readonly number[]) => {
  const average = mean(values);
  return Math.sqrt(mean(values.map((value) => (value - average) ** 2)));
};

export function baselineForecast(history: readonly number[], horizon: number): ForecastBand {
  const last = history.at(-1);
  if (!last) throw new Error('baselineForecast needs at least one price');
  const returns = logReturns(history.slice(-LOOKBACK - 1));
  const drift = mean(returns) * DRIFT_SHRINK;
  const vol = stdev(returns);
  const band: ForecastBand = { p10: [], p50: [], p90: [] };
  for (let step = 1; step <= horizon; step += 1) {
    const center = Math.log(last) + drift * step;
    const spread = Z90 * vol * Math.sqrt(step);
    band.p10.push(Math.exp(center - spread));
    band.p50.push(Math.exp(center));
    band.p90.push(Math.exp(center + spread));
  }
  return band;
}
