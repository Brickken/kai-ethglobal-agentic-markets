import { afterEach, describe, expect, it, vi } from 'vitest';
import { startIntervalTrigger } from '../src/agent/intervalTrigger.ts';
import type { RunRecord } from '../src/agent/runs.ts';
import { createLogger } from '../src/logger.ts';

const run: RunRecord = { id: 'run', goal: 'Scheduled goal', status: 'running', startedAt: '2026-12-05T10:00:00.000Z' };

const nextRunAt = (status: ReturnType<ReturnType<typeof startIntervalTrigger>['status']>) =>
  status.status === 'enabled' ? Date.parse(status.nextRunAt) : Number.NaN;

describe('interval trigger schedule', () => {
  afterEach(() => vi.useRealTimers());

  it('never reports a next run in the past when the process falls behind', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-05T10:00:00.000Z'));
    const start = vi.fn(async () => run);
    const trigger = startIntervalTrigger({
      runs: { start },
      goal: 'Scheduled goal',
      intervalMs: 60_000,
      logger: createLogger('silent'),
    });

    try {
      // A blocked event loop moves the wall clock several intervals without firing the timer.
      vi.setSystemTime(new Date('2026-12-05T10:05:00.000Z'));
      expect(nextRunAt(trigger.status())).toBeGreaterThanOrEqual(Date.now());

      await vi.advanceTimersByTimeAsync(60_000);
      expect(start).toHaveBeenCalledTimes(1);
      expect(trigger.status()).toEqual({
        status: 'enabled',
        intervalMs: 60_000,
        nextRunAt: new Date(Date.now() + 60_000).toISOString(),
      });
    } finally {
      trigger.stop();
    }
  });

  it('stops arming new ticks once stopped', async () => {
    vi.useFakeTimers();
    const start = vi.fn(async () => run);
    const trigger = startIntervalTrigger({
      runs: { start },
      goal: 'Scheduled goal',
      intervalMs: 1_000,
      logger: createLogger('silent'),
    });
    await vi.advanceTimersByTimeAsync(1_000);
    trigger.stop();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(start).toHaveBeenCalledTimes(1);
    expect(trigger.status()).toEqual({ status: 'disabled' });
  });
});
