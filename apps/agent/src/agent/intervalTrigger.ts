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
  let nextRunAt = Date.now() + intervalMs;

  async function tick(): Promise<void> {
    nextRunAt = Date.now() + intervalMs;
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

  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref();
  logger.info({ intervalMs }, 'Interval trigger enabled');
  return {
    status: () =>
      controller.signal.aborted
        ? { status: 'disabled' }
        : { status: 'enabled', intervalMs, nextRunAt: new Date(nextRunAt).toISOString() },
    stop: () => {
      clearInterval(timer);
      controller.abort();
    },
  };
}
