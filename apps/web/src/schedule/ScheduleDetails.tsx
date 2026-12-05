'use client';

import { useEffect, useState } from 'react';
import {
  formatNextRunAt,
  intervalTriggerSchema,
  projectNextRunAt,
  scheduleDescription,
  type IntervalTrigger,
} from './intervalSchedule';

// Give the agent a moment to re-arm its timer before asking for the new time.
const refreshDelayMs = 1_000;

async function readTrigger(signal: AbortSignal): Promise<IntervalTrigger> {
  const response = await fetch('/api/kai/health', { signal, cache: 'no-store' });
  if (!response.ok) return undefined;
  const body: unknown = await response.json();
  return intervalTriggerSchema.parse((body as { intervalTrigger?: unknown } | null)?.intervalTrigger);
}

export function ScheduleDetails({ trigger: initial }: { trigger: IntervalTrigger }) {
  const [trigger, setTrigger] = useState(initial);
  const enabled = trigger?.status === 'enabled' ? trigger : undefined;
  const nextRunAt = enabled?.nextRunAt;
  const intervalMs = enabled?.intervalMs;

  // The page renders once, so refresh the time from /health whenever it passes.
  useEffect(() => {
    if (!nextRunAt || !intervalMs) return;
    const controller = new AbortController();
    const timer = setTimeout(
      async () => {
        const fallback = {
          status: 'enabled',
          intervalMs,
          nextRunAt: projectNextRunAt(nextRunAt, intervalMs, Date.now()),
        } as const;
        try {
          const latest = await readTrigger(controller.signal);
          if (controller.signal.aborted) return;
          const fresh = latest?.status !== 'enabled' || !latest.nextRunAt || Date.parse(latest.nextRunAt) > Date.now();
          setTrigger(latest && fresh ? latest : fallback);
        } catch {
          if (!controller.signal.aborted) setTrigger(fallback);
        }
      },
      Math.max(Date.parse(nextRunAt) - Date.now(), 0) + refreshDelayMs,
    );
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [nextRunAt, intervalMs]);

  return (
    <>
      <p>{scheduleDescription(trigger)}</p>
      {nextRunAt && (
        <p>
          Next scheduled run <time dateTime={nextRunAt}>{formatNextRunAt(nextRunAt)}</time>
        </p>
      )}
    </>
  );
}
