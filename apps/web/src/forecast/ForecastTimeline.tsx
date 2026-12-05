'use client';

import { useEffect, useId, useRef, useState, type PointerEvent } from 'react';
import { forecastChart, readingAt } from './chart';
import {
  FORECAST_LENSES,
  SIZING_POLICIES,
  type ForecastLens,
  type ForecastList,
  type ForecastPreview,
  type SizingPolicy,
} from './contracts';
import { requestForecastPreview } from './forecastClient';
import styles from './forecast.module.css';

const lensLabels: Record<ForecastLens, string> = {
  median: 'Median',
  bear: 'Bear',
  bull: 'Bull',
  fan: 'Fan',
  break: 'Break',
};
const modelLabels: Record<string, string> = { baseline: 'Baseline', 'timesfm-2.5': 'TimesFM 2.5' };
const positionLabels = { 'below-p10': 'below p10', inside: 'inside p10–p90', 'above-p90': 'above p90' } as const;

const usd = (value: number) =>
  `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const usdc = (value: number) => `${value.toLocaleString('en-US')} USDC`;
const signedPct = (value: number) => `${value > 0 ? '+' : ''}${value.toFixed(1)}%`;
const hoursLabel = (hours: number) => `${hours > 0 ? '+' : ''}${hours}h`;

const padding = { top: 10, right: 12, bottom: 22, left: 58 };

function useSize() {
  const [element, attach] = useState<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      setSize({ width: Math.round(entry.contentRect.width), height: Math.round(entry.contentRect.height) });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return { attach, ...size };
}

function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  names,
}: {
  label: string;
  options: readonly T[];
  value: T;
  onChange: (value: T) => void;
  names: (value: T) => string;
}) {
  return (
    <div className={styles.segmented} role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <button
          key={option}
          type="button"
          role="radio"
          aria-checked={option === value}
          className={styles.segment}
          onClick={() => onChange(option)}
        >
          {names(option)}
        </button>
      ))}
    </div>
  );
}

export function ForecastTimeline({ initial }: { initial: ForecastList }) {
  const { outlook, snapshots } = initial;
  const [snapshotId, setSnapshotId] = useState(
    () => (snapshots.find((entry) => entry.model.name.startsWith('timesfm')) ?? snapshots[0])?.id ?? '',
  );
  const [lens, setLens] = useState<ForecastLens>('break');
  const [sizing, setSizing] = useState<SizingPolicy>('tight');
  const [preview, setPreview] = useState<ForecastPreview>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [hoverX, setHoverX] = useState<number>();
  const controller = useRef<AbortController | null>(null);
  const { attach: attachChart, width, height } = useSize();
  const titleId = useId();

  useEffect(() => () => controller.current?.abort(), []);

  const snapshot = snapshots.find((entry) => entry.id === snapshotId) ?? snapshots[0];
  if (!snapshot) return <p>No forecast snapshots yet. Run pnpm forecast to freeze one.</p>;
  const live = outlook.forecasts.find((entry) => entry.id === snapshot.id);
  const shownPreview = preview?.snapshotId === snapshot.id && preview.lens === lens && preview.sizing === sizing;
  const result = shownPreview ? preview : undefined;

  function change(update: () => void) {
    controller.current?.abort();
    setPending(false);
    setError(undefined);
    update();
  }

  async function replay() {
    if (!snapshot) return;
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setPending(true);
    setError(undefined);
    try {
      setPreview(await requestForecastPreview({ snapshotId: snapshot.id, lens, sizing }, current.signal));
    } catch (failure) {
      if (!current.signal.aborted) setError(failure instanceof Error ? failure.message : 'The preview failed.');
    } finally {
      if (controller.current === current) setPending(false);
    }
  }

  const chart =
    width > 0 && height > 0
      ? forecastChart(
          snapshot,
          { width, height, padding },
          { path: result?.path, poolPrice: outlook.poolPrice, nowHours: live?.now?.hoursAhead },
        )
      : undefined;
  const reading = chart && hoverX !== undefined ? readingAt(snapshot, chart.hoursAt(hoverX), result) : undefined;
  const readingX = chart && reading ? chart.x(reading.hours) : undefined;
  const blockedReasons = [...new Set(result?.steps.filter((step) => step.status === 'blocked').map((s) => s.reason))];

  function onPointerMove(event: PointerEvent<SVGRectElement>) {
    const bounds = event.currentTarget.ownerSVGElement?.getBoundingClientRect();
    if (bounds) setHoverX(event.clientX - bounds.left);
  }

  return (
    <div className={styles.forecast}>
      <div className={styles.controls}>
        {snapshots.length > 1 && (
          <Segmented
            label="Forecast model"
            options={snapshots.map((entry) => entry.id)}
            value={snapshot.id}
            onChange={(value) => change(() => setSnapshotId(value))}
            names={(id) => {
              const name = snapshots.find((entry) => entry.id === id)?.model.name ?? id;
              return modelLabels[name] ?? name;
            }}
          />
        )}
        <Segmented
          label="Scenario lens"
          options={FORECAST_LENSES}
          value={lens}
          onChange={(value) => change(() => setLens(value))}
          names={(value) => lensLabels[value]}
        />
        <Segmented
          label="Mandate caps sizing"
          options={SIZING_POLICIES}
          value={sizing}
          onChange={(value) => change(() => setSizing(value))}
          names={(value) => (value === 'tight' ? 'Tight' : 'Buffered')}
        />
        <button type="button" className={styles.replay} onClick={replay} disabled={pending}>
          {pending ? 'Replaying on RAMS…' : 'Replay on RAMS'}
        </button>
      </div>

      <p className={styles.summary} id={titleId}>
        {snapshot.asset.symbol}/{snapshot.asset.quote} · {snapshot.source.description} Chainlink to block{' '}
        {snapshot.source.untilBlock.toLocaleString('en-US')} · last {usd(snapshot.summary.lastPrice)} · median{' '}
        {signedPct(snapshot.summary.medianChangePct)} at +{snapshot.horizon * snapshot.tickHours}h
        {outlook.poolPrice !== null && (
          <>
            {' '}
            · pool {usd(outlook.poolPrice)}
            {live?.now?.poolPricePosition
              ? ` (${positionLabels[live.now.poolPricePosition]})`
              : ' (outside snapshot window)'}
          </>
        )}
      </p>

      <div className={styles.chart} ref={attachChart}>
        {chart && (
          <svg
            width={width}
            height={height}
            role="img"
            aria-labelledby={titleId}
            onPointerLeave={() => setHoverX(undefined)}
          >
            <g className={styles.grid}>
              {chart.yTicks.map((tick) => (
                <g key={tick.price}>
                  <line x1={chart.plot.left} x2={chart.plot.left + chart.plot.width} y1={tick.y} y2={tick.y} />
                  <text x={chart.plot.left - 6} y={tick.y} dy="0.32em" textAnchor="end">
                    {usd(tick.price).replace(/\.00$/, '')}
                  </text>
                </g>
              ))}
              {chart.xTicks.map((tick) => (
                <text key={tick.hours} x={tick.x} y={height - 6} textAnchor="middle">
                  {hoursLabel(tick.hours)}
                </text>
              ))}
              <line
                className={styles.now}
                x1={chart.x(0)}
                x2={chart.x(0)}
                y1={chart.plot.top}
                y2={chart.plot.top + chart.plot.height}
              />
            </g>
            <path className={styles.band} d={chart.band} />
            <path className={styles.history} d={chart.history} />
            <path className={styles.median} d={chart.median} />
            {chart.lens && <path className={styles.lens} d={chart.lens} />}
            {result?.steps.map((step) =>
              step.status === 'executed' ? (
                <circle
                  key={step.hoursAhead}
                  className={styles.executed}
                  cx={chart.x(step.hoursAhead)}
                  cy={chart.y(step.price)}
                  r={4}
                />
              ) : (
                <path
                  key={step.hoursAhead}
                  className={styles.blocked}
                  transform={`translate(${chart.x(step.hoursAhead)},${chart.y(step.price)})`}
                  d="M-4,-4L4,4M-4,4L4,-4"
                />
              ),
            )}
            {chart.pool && <circle className={styles.pool} cx={chart.pool.x} cy={chart.pool.y} r={5} />}
            {readingX !== undefined && (
              <line
                className={styles.crosshair}
                x1={readingX}
                x2={readingX}
                y1={chart.plot.top}
                y2={chart.plot.top + chart.plot.height}
              />
            )}
            <rect
              className={styles.hit}
              x={chart.plot.left}
              y={chart.plot.top}
              width={chart.plot.width}
              height={chart.plot.height}
              onPointerMove={onPointerMove}
            />
          </svg>
        )}
        {reading && readingX !== undefined && (
          <div
            className={styles.tooltip}
            style={readingX > width / 2 ? { right: width - readingX + 10 } : { left: readingX + 10 }}
            role="status"
          >
            <strong>{hoursLabel(reading.hours)}</strong>
            {reading.kind === 'history' ? (
              <span>Chainlink {usd(reading.price)}</span>
            ) : (
              <>
                <span>p90 {usd(reading.p90)}</span>
                <span>p50 {usd(reading.p50)}</span>
                <span>p10 {usd(reading.p10)}</span>
              </>
            )}
            {reading.lensPrice !== undefined && <span>lens {usd(reading.lensPrice)}</span>}
            {reading.kind === 'forecast' && reading.swap && (
              <span>
                {reading.swap.status === 'executed' ? '● swap' : '× blocked'} {usdc(reading.swap.amountIn)}
                {reading.swap.status === 'blocked' && ` · ${reading.swap.reason}`}
              </span>
            )}
          </div>
        )}
      </div>

      <ul className={styles.legend} aria-label="Legend">
        <li data-mark="history">Chainlink history</li>
        <li data-mark="median">Median (p50)</li>
        <li data-mark="band">p10–p90 band</li>
        {result && <li data-mark="lens">{result.lensInfo.title}</li>}
        {result && <li data-mark="executed">Simulated outflow executed</li>}
        {result && <li data-mark="blocked">Blocked by RAMS</li>}
        {chart?.pool && <li data-mark="pool">Uniswap pool at load</li>}
      </ul>

      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      {result ? (
        <div className={styles.result} aria-live="polite">
          <p>
            {result.lensInfo.summary} Dip-buying plan: 500 USDC per step plus 250 per 1% drop. Caps{' '}
            {usdc(result.limits.maxPerSwap)} per swap and {usdc(result.limits.maxCumulative)} in total:{' '}
            <strong>{result.executed} executed</strong>,{' '}
            <strong>
              {result.blocked} blocked{blockedReasons.length > 0 && ` (${blockedReasons.join(', ')})`}
            </strong>
            .
          </p>
          <details>
            <summary>Swap table</summary>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th scope="col">Hour</th>
                  <th scope="col">ETH price</th>
                  <th scope="col">USDC in</th>
                  <th scope="col">RAMS</th>
                </tr>
              </thead>
              <tbody>
                {result.steps.map((step) => (
                  <tr key={step.hoursAhead} data-status={step.status}>
                    <td>{hoursLabel(step.hoursAhead)}</td>
                    <td>{usd(step.price)}</td>
                    <td>{step.amountIn.toLocaleString('en-US')}</td>
                    <td>{step.status === 'executed' ? '● executed' : `× ${step.reason}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </div>
      ) : (
        <p className={styles.hint}>
          Replay a lens to see which swaps the mandate would let through, simulated on the real RAMS contracts before
          any run. Forecasts are scenario inputs, not advice.
        </p>
      )}
    </div>
  );
}
