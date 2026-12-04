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

export function scheduleDescription(trigger: z.infer<typeof intervalTriggerSchema>) {
  if (!trigger) return 'Schedule status unavailable. Scheduled runs still appear in the live history.';
  if (trigger.status === 'disabled') return 'The interval trigger is disabled.';
  return `The interval trigger is enabled · every ${trigger.intervalMs / 1000} seconds.`;
}
