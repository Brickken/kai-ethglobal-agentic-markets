// Geometry of the forecast chart: hours on x (0 = last observed price), ETH price on y. Pure, so it is testable.
import type { ForecastPreview, ForecastSnapshot } from './contracts';

/** Hours of history drawn before the forecast; more would squash the 48 h forecast into a sliver. */
export const SHOWN_HISTORY_HOURS = 96;

export interface ChartBox {
  width: number;
  height: number;
  padding: { top: number; right: number; bottom: number; left: number };
}

export interface ChartPoint {
  hours: number;
  price: number;
}

const round = (value: number) => Math.round(value * 10) / 10;

function linePath(points: readonly { x: number; y: number }[]) {
  return points.map((point, index) => `${index === 0 ? 'M' : 'L'}${round(point.x)},${round(point.y)}`).join('');
}

/** Nice round tick values covering [min, max], about `count` of them. */
export function niceTicks(min: number, max: number, count = 4) {
  const span = max - min || Math.abs(max) || 1;
  const raw = span / count;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((factor) => factor * magnitude).find((value) => value >= raw) ?? raw;
  const ticks: number[] = [];
  for (let value = Math.ceil(min / step) * step; value <= max + step * 1e-9; value += step) {
    ticks.push(Math.round(value / step) * step);
  }
  return ticks;
}

export function forecastChart(
  snapshot: ForecastSnapshot,
  box: ChartBox,
  extra: { path?: readonly number[]; poolPrice?: number | null; nowHours?: number } = {},
) {
  const tick = snapshot.tickHours;
  const shown = Math.min(snapshot.history.length, Math.floor(SHOWN_HISTORY_HOURS / tick) + 1);
  const history: ChartPoint[] = snapshot.history
    .slice(-shown)
    .map((price, index) => ({ hours: (index - shown + 1) * tick, price }));
  const last = snapshot.history.at(-1) ?? snapshot.p50[0] ?? 0;
  const band = (values: readonly number[]): ChartPoint[] => [
    { hours: 0, price: last },
    ...values.map((price, index) => ({ hours: (index + 1) * tick, price })),
  ];
  const p10 = band(snapshot.p10);
  const p50 = band(snapshot.p50);
  const p90 = band(snapshot.p90);
  const lens = extra.path?.map((price, index) => ({ hours: index * tick, price })) ?? [];

  const { poolPrice, nowHours } = extra;
  const withinHorizon = nowHours !== undefined && nowHours >= 0 && nowHours <= snapshot.horizon * tick;
  const values = [...history, ...p10, ...p90, ...lens].map((point) => point.price);
  if (poolPrice != null && withinHorizon) values.push(poolPrice);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const pad = (high - low) * 0.06 || Math.abs(high) * 0.02 || 1;
  const yDomain = [low - pad, high + pad] as const;
  const xDomain = [history[0]?.hours ?? 0, snapshot.horizon * tick] as const;

  const { width, height, padding } = box;
  const plotWidth = Math.max(1, width - padding.left - padding.right);
  const plotHeight = Math.max(1, height - padding.top - padding.bottom);
  const x = (hours: number) => padding.left + ((hours - xDomain[0]) / (xDomain[1] - xDomain[0] || 1)) * plotWidth;
  const y = (price: number) => padding.top + (1 - (price - yDomain[0]) / (yDomain[1] - yDomain[0])) * plotHeight;
  const toXY = (points: readonly ChartPoint[]) => points.map((point) => ({ x: x(point.hours), y: y(point.price) }));
  const hoursAt = (pixelX: number) => xDomain[0] + ((pixelX - padding.left) / plotWidth) * (xDomain[1] - xDomain[0]);

  return {
    x,
    y,
    hoursAt,
    xDomain,
    yDomain,
    plot: { left: padding.left, top: padding.top, width: plotWidth, height: plotHeight },
    history: linePath(toXY(history)),
    median: linePath(toXY(p50)),
    band: `${linePath(toXY(p90))}${linePath(toXY([...p10].reverse())).replace(/^M/, 'L')}Z`,
    lens: lens.length ? linePath(toXY(lens)) : null,
    pool: poolPrice != null && withinHorizon ? { x: x(nowHours), y: y(poolPrice), price: poolPrice } : null,
    yTicks: niceTicks(yDomain[0], yDomain[1]).map((price) => ({ price, y: y(price) })),
    xTicks: [xDomain[0], xDomain[0] / 2, 0, xDomain[1] / 2, xDomain[1]].map((hours) => ({
      hours: Math.round(hours),
      x: x(hours),
    })),
  };
}

/** Values under the cursor: history before 0 h, the band after it, and the replayed lens and swap when there is one. */
export function readingAt(snapshot: ForecastSnapshot, hours: number, preview?: ForecastPreview) {
  const tick = snapshot.tickHours;
  const step = Math.round(hours / tick);
  const last = snapshot.history.at(-1) ?? 0;
  const at = step * tick;
  const lensPrice = preview?.path[step];
  const swap = preview?.steps.find((entry) => entry.hoursAhead === at);
  if (step <= 0) {
    const price = snapshot.history.at(step - 1);
    return price === undefined
      ? undefined
      : { kind: 'history' as const, hours: at, price, lensPrice: step === 0 ? lensPrice : undefined };
  }
  if (step > snapshot.horizon) return undefined;
  const index = step - 1;
  return {
    kind: 'forecast' as const,
    hours: at,
    p10: snapshot.p10[index] ?? last,
    p50: snapshot.p50[index] ?? last,
    p90: snapshot.p90[index] ?? last,
    lensPrice,
    swap,
  };
}
