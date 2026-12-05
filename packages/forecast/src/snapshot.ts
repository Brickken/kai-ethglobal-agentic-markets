// Builds a forecast snapshot from on-chain history with any forecaster, and reads the committed snapshots.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Forecaster } from './forecasters.ts';
import { forecastSnapshotSchema, type ForecastSnapshot, type HistorySource } from './types.ts';

/** Context sent to the model: two weeks of hourly prices. */
export const MAX_CONTEXT = 336;
/** Prices kept in the snapshot for display and as the starting price: one week of hourly prices. */
export const KEPT_HISTORY = 168;

export interface BuildSnapshotInput {
  asset: ForecastSnapshot['asset'];
  source: HistorySource;
  tickHours: number;
  /** Prices on the tick grid, oldest first, the last one at `source.untilTime`. */
  closes: readonly number[];
  horizon: number;
  /** ISO timestamp supplied by the caller. */
  createdAt: string;
}

export async function buildForecastSnapshot(forecaster: Forecaster, input: BuildSnapshotInput) {
  const { asset, source, tickHours, closes, horizon, createdAt } = input;
  if (closes.length < 30) throw new Error(`${asset.id}: need at least 30 prices, got ${closes.length}`);
  const { p10, p50, p90, detail, license } = await forecaster.forecast({
    history: closes.slice(-MAX_CONTEXT),
    horizon,
  });
  return forecastSnapshotSchema.parse({
    version: 1,
    id: snapshotId(asset.id, forecaster.model),
    asset,
    model: { name: forecaster.model, detail, license },
    source,
    createdAt,
    tickHours,
    history: closes.slice(-KEPT_HISTORY),
    historyEnd: source.untilTime,
    horizon,
    // Quantile heads can cross on noisy inputs: enforce p10 ≤ p50 ≤ p90 per step.
    p10: p10.map((value, index) => Math.min(value, p50[index] ?? value)),
    p50,
    p90: p90.map((value, index) => Math.max(value, p50[index] ?? value)),
  } satisfies ForecastSnapshot);
}

export const snapshotId = (assetId: string, model: Forecaster['model']) => `${assetId}-${model.replace('.', '')}`;

/** Committed snapshots, built by `pnpm forecast` and read by the agent. */
export const SNAPSHOT_DIR = join(import.meta.dirname, '..', 'snapshots');

/** Every valid snapshot in `dir`, sorted by id. Invalid files are reported, not silently skipped. */
export function readSnapshots(dir = SNAPSHOT_DIR): ForecastSnapshot[] {
  return readdirSync(dir)
    .filter((file) => file.endsWith('.json'))
    .sort()
    .map((file) => {
      const parsed = forecastSnapshotSchema.safeParse(JSON.parse(readFileSync(join(dir, file), 'utf8')));
      if (!parsed.success) throw new Error(`Invalid forecast snapshot ${file}: ${parsed.error.message}`);
      return parsed.data;
    });
}
