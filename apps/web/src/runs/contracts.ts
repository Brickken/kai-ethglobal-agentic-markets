import { kaiEventSchema, txHashSchema } from '@kai/shared';
import { z } from 'zod';
import { runSourceSchema } from '@/schedule/intervalSchedule';

export const runIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
export const eventCursorSchema = z
  .string()
  .regex(/^\d{1,16}$/)
  .refine((value) => Number.isSafeInteger(Number(value)));
export const maxGoalLength = 4000;
export const goalSchema = z.string().trim().min(1).max(maxGoalLength);
export const runRequestSchema = z.strictObject({ goal: goalSchema });

export const runSchema = z.object({
  id: runIdSchema,
  goal: z.string(),
  status: z.enum(['running', 'completed', 'failed']),
  startedAt: z.iso.datetime(),
  source: runSourceSchema,
  finishedAt: z.iso.datetime().optional(),
  summary: z.string().optional(),
  error: z.string().optional(),
});
export const runListSchema = z.array(runSchema);
export const pendingRunSchema = z.object({ code: z.literal('TRANSACTION_PENDING'), txHash: txHashSchema });
export const busyRunSchema = z.object({ activeRunId: runIdSchema.optional() });
export const eventHistorySchema = z.array(z.object({ id: eventCursorSchema }).loose());
export type Run = z.infer<typeof runSchema>;

// The current frontend base carries the common events. The Treasury Transfer API adds optional evidence to them.
// Keep those fields during parsing so the dashboard works with both versions of @kai/shared.
const reasonSourceSchema = z.enum([
  'preflight',
  'simulation',
  'onchain_revert_data',
  'parent_block_replay',
  'receipt_status',
]);
const eventEvidence = z.object({
  id: eventCursorSchema,
  runId: runIdSchema.optional(),
  explorerUrl: z.string().optional(),
  reasonSource: reasonSourceSchema.optional(),
  tokenSymbol: z.string().optional(),
  amountFormatted: z.string().optional(),
  perTransactionCapFormatted: z.string().nullable().optional(),
  treasuryBalanceFormatted: z.string().optional(),
});
export const runEventSchema = z.intersection(kaiEventSchema, eventEvidence);
export type RunEvent = z.infer<typeof runEventSchema>;
