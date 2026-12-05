import { z } from 'zod';

export const intervalTriggerSchema = z
  .discriminatedUnion('status', [
    z.object({ status: z.literal('disabled') }),
    z.object({
      status: z.literal('enabled'),
      intervalMs: z.number().int().positive().max(2_147_483_647),
      nextRunAt: z.iso.datetime().optional(),
    }),
  ])
  .optional()
  .catch(undefined);

export const runSourceSchema = z.enum(['manual', 'interval']).optional().catch(undefined);

export type IntervalTrigger = z.infer<typeof intervalTriggerSchema>;

const hour = 3_600_000;
const minute = 60_000;
const nextRunFormatter = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'UTC',
});

function formatInterval(intervalMs: number) {
  if (intervalMs % hour === 0) return formatUnit(intervalMs / hour, 'hour');
  if (intervalMs % minute === 0) return formatUnit(intervalMs / minute, 'minute');
  return formatUnit(intervalMs / 1000, 'second');
}

function formatUnit(value: number, unit: 'hour' | 'minute' | 'second') {
  return new Intl.NumberFormat('en', { style: 'unit', unit, unitDisplay: 'long', maximumFractionDigits: 3 }).format(
    value,
  );
}

export function formatNextRunAt(timestamp: string) {
  return `${nextRunFormatter.format(new Date(timestamp))} UTC`;
}

export function scheduleDescription(trigger: IntervalTrigger) {
  if (!trigger) return 'Schedule status unavailable. Scheduled runs still appear in the live history.';
  if (trigger.status === 'disabled') return 'The interval trigger is disabled.';
  return `The interval trigger is enabled · every ${formatInterval(trigger.intervalMs)}.`;
}

/** Rolls a reported next run forward by whole intervals until it is after `now`. */
export function projectNextRunAt(nextRunAt: string, intervalMs: number, now: number) {
  const reported = Date.parse(nextRunAt);
  if (reported > now) return nextRunAt;
  return new Date(reported + (Math.floor((now - reported) / intervalMs) + 1) * intervalMs).toISOString();
}
