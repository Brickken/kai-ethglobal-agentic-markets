import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { replayTransfers, transferPreviewSchema } from '../src/index.ts';

const recipient = '0x0000000000000000000000000000000000000020';
const otherRecipient = '0x0000000000000000000000000000000000000021';
const request = {
  goal: 'Pay the treasury as the spending bucket refills.',
  allowedRecipient: recipient,
  initialBalance: '1000',
  limits: {
    validForSeconds: 30,
    maxPerTransaction: '150',
    maxCumulative: '180',
    bucket: { capacity: '100', available: '100', refillAmount: '100', refillPeriod: 10 },
  },
  steps: [
    { afterSeconds: 0, recipient, amount: '100' },
    { afterSeconds: 1, recipient, amount: '30' },
    { afterSeconds: 2, recipient: otherRecipient, amount: '30' },
    { afterSeconds: 3, recipient, amount: '151' },
    { afterSeconds: 10, recipient, amount: '70' },
    { afterSeconds: 11, recipient, amount: '20' },
    { afterSeconds: 31, recipient, amount: '5' },
  ],
};

describe('transfer preview input', () => {
  it('rejects invalid numbers and out-of-order steps', () => {
    expect(transferPreviewSchema.safeParse({ ...request, initialBalance: '1.2' }).success).toBe(false);
    expect(transferPreviewSchema.safeParse({ ...request, initialBalance: '9'.repeat(78) }).success).toBe(false);
    expect(transferPreviewSchema.safeParse({ ...request, steps: request.steps.toReversed() }).success).toBe(false);
  });

  it('rejects a bucket with more availability than capacity', () => {
    expect(
      transferPreviewSchema.safeParse({
        ...request,
        limits: { ...request.limits, bucket: { ...request.limits.bucket, available: '101' } },
      }).success,
    ).toBe(false);
  });
});

it.skipIf(!process.env.KAI_E2E)(
  'replays transfer decisions and refills with the actual RAMS contracts',
  async () => {
    const requestData = transferPreviewSchema.parse(request);
    const contractsDir = fileURLToPath(new URL('../../../contracts', import.meta.url));
    const result = await replayTransfers(requestData, { contractsDir });
    expect(result).toMatchObject({ source: 'sim', goal: request.goal, fork: null });
    expect(result.steps.map((step) => step.reason)).toEqual([
      'OK',
      'RATE_LIMITED',
      'CONSTRAINT_FAILED',
      'OVER_TX_CAP',
      'OK',
      'OVER_CUMULATIVE_CAP',
      'EXPIRED',
    ]);
    expect(result.steps[1]).toMatchObject({ available: '10', cumulativeUsed: '100', balance: '900' });
    expect(result.steps[4]).toMatchObject({ available: '30', cumulativeUsed: '170', balance: '830' });
    expect(await replayTransfers(requestData, { contractsDir })).toEqual(result);
  },
  60_000,
);
