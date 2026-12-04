import { z } from 'zod';
import { busyRunSchema, pendingRunSchema, runListSchema, runSchema } from './contracts';
import { eventSnapshot } from './runState';

const statusError = z.object({ error: z.string().max(512) });

export async function fetchHistory(signal: AbortSignal) {
  const [runs, events] = await Promise.all([
    fetch('/api/kai/runs', { signal, cache: 'no-store' }),
    fetch('/api/kai/events', { signal, cache: 'no-store' }),
  ]);
  if ([401, 403].includes(runs.status) || [401, 403].includes(events.status)) {
    throw new Error('Operator access expired. Sign in again to continue.');
  }
  if (!runs.ok || !events.ok) throw new Error('Run history is currently unavailable.');
  return { runs: runListSchema.parse(await runs.json()), ...eventSnapshot(await events.json()) };
}

export async function submitRun(goal: string) {
  const response = await fetch('/api/kai/runs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ goal }),
  });
  const body: unknown = await response.json().catch(() => undefined);
  if (response.status === 202) return { status: 'started', run: runSchema.parse(body) } as const;
  if (response.status === 409) {
    const pending = pendingRunSchema.safeParse(body);
    if (pending.success) return { status: 'pending', hash: pending.data.txHash } as const;
    const busy = busyRunSchema.safeParse(body);
    return { status: 'busy', runId: busy.success ? busy.data.activeRunId : undefined } as const;
  }
  if (response.status >= 500 && response.status !== 503) throw new Error('Submission could not be confirmed.');
  const error = statusError.safeParse(body);
  return {
    status: 'rejected',
    message: error.success ? error.data.error : 'The agent rejected this request.',
  } as const;
}
