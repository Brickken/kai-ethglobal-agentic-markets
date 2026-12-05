import type { Logger } from '../logger.ts';
import { RunBusyError, RunPendingTransactionError, type RunManager } from './runs.ts';

/** Schedule state reported on GET /health. */
export type IntervalTriggerStatus =
  { status: 'disabled' } | { status: 'enabled'; intervalMs: number; nextRunAt: string };

export interface IntervalTrigger {
  status(): IntervalTriggerStatus;
  stop(): void;
}

export function startIntervalTrigger(options: {
  runs: Pick<RunManager, 'start'>;
  logger: Logger;
  intervalMs: number;
  goal: string;
}): IntervalTrigger {
  const { runs, logger, intervalMs, goal } = options;
  const controller = new AbortController();
  let admitting = false;
  let nextRunAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  // Re-arm from the moment a tick actually fires, so a delayed event loop
  // shifts the schedule instead of reporting a nextRunAt that has already passed.
  function schedule(): void {
    if (controller.signal.aborted) return;
    nextRunAt = Date.now() + intervalMs;
    timer = setTimeout(() => void tick(), intervalMs);
    timer.unref();
  }

  async function tick(): Promise<void> {
    schedule();
    if (admitting || controller.signal.aborted) return;
    admitting = true;
    try {
      const run = await runs.start(goal, controller.signal, 'interval');
      logger.info({ runId: run.id }, 'Interval trigger started a run');
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof RunPendingTransactionError) {
        logger.debug({ hash: error.hash }, 'Interval tick skipped pending receipt');
      } else if (!(error instanceof RunBusyError)) {
        logger.warn('Interval trigger could not start a run');
      }
    } finally {
      admitting = false;
    }
  }

  schedule();
  logger.info({ intervalMs }, 'Interval trigger enabled');
  return {
    status: () =>
      controller.signal.aborted
        ? { status: 'disabled' }
        : {
            status: 'enabled',
            intervalMs,
            // The timer can be overdue while the event loop is blocked; it fires as soon as it can.
            nextRunAt: new Date(Math.max(nextRunAt, Date.now())).toISOString(),
          },
    stop: () => {
      clearTimeout(timer);
      controller.abort();
    },
  };
}
