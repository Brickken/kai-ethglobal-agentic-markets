import { addressSchema } from '@kai/shared';
import { maxUint256, zeroAddress } from 'viem';
import { z } from 'zod';

const day = 86_400;
const uint256 = z
  .string()
  .regex(/^\d{1,78}$/)
  .transform((value) => BigInt(value))
  .refine((value) => value <= maxUint256, 'Amount exceeds uint256');
const recipient = addressSchema.refine((value) => value !== zeroAddress, 'Recipient cannot be the zero address');

export const transferPreviewSchema = z.strictObject({
  goal: z.string().trim().min(1).max(4000),
  allowedRecipient: recipient,
  initialBalance: uint256,
  limits: z.strictObject({
    validForSeconds: z
      .number()
      .int()
      .min(1)
      .max(365 * day),
    maxPerTransaction: uint256.nullable(),
    maxCumulative: uint256.nullable(),
    bucket: z
      .strictObject({
        capacity: uint256.refine((value) => value < maxUint256, 'Use null for an unlimited bucket'),
        available: uint256,
        refillAmount: uint256,
        refillPeriod: z
          .number()
          .int()
          .min(1)
          .max(365 * day),
      })
      .refine((bucket) => bucket.available <= bucket.capacity, {
        path: ['available'],
        message: 'Available amount exceeds capacity',
      })
      .nullable(),
  }),
  steps: z
    .array(
      z.strictObject({
        afterSeconds: z
          .number()
          .int()
          .min(0)
          .max(30 * day),
        recipient,
        amount: uint256.refine((value) => value > 0n, 'Transfer amount must be positive'),
      }),
    )
    .min(1)
    .max(30)
    .superRefine((steps, ctx) => {
      for (const [index, step] of steps.entries()) {
        if (step.afterSeconds < (steps[index - 1]?.afterSeconds ?? 0)) {
          ctx.addIssue({ code: 'custom', path: [index, 'afterSeconds'], message: 'Steps must be ordered by time' });
        }
      }
    }),
});

export type TransferPreview = z.output<typeof transferPreviewSchema>;
