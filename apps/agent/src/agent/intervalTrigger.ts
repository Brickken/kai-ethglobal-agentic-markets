import type { Logger } from '../logger.ts';
import { RunBusyError, RunPendingTransactionError, type RunManager } from './runs.ts';

export function startIntervalTrigger(options: {
  runs: Pick<RunManager, 'start'>;
  logger: Logger;
  intervalMs: number;
  goal: string;
}): () => void {
  const { runs, logger, intervalMs, goal } = options;
  const controller = new AbortController();
  let admitting = false;

  async function tick(): Promise<void> {
    if (admitting || controller.signal.aborted) return;
    admitting = true;
    try {
      const run = await runs.start(goal, controller.signal);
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
  return () => {
    clearInterval(timer);
    controller.abort();
  };
}
