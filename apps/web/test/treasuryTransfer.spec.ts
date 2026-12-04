import { describe, expect, it } from 'vitest';
import { treasuryTransferContext, treasuryTransferGoal } from '@/skills/treasuryTransfer';

const token = '0x0000000000000000000000000000000000000011';
const recipient = '0x0000000000000000000000000000000000000022';
const configuration = { token, recipient };
const mandate = { exists: true, target: token, treasury: recipient, token: { decimals: 6 } };
const context = { token, recipient, decimals: 6 };

describe('Treasury Transfer goal template', () => {
  it('only offers the template for the configured skill and matching on-chain context', () => {
    expect(treasuryTransferContext('treasury-transfer', configuration, mandate)).toEqual(context);
    expect(treasuryTransferContext(null, configuration, mandate)).toBeUndefined();
    expect(
      treasuryTransferContext('treasury-transfer', configuration, { ...mandate, treasury: token }),
    ).toBeUndefined();
  });

  it('keeps the approved recipient and exact amount in the goal', () => {
    expect(treasuryTransferGoal('1.000001', context)).toBe(
      `Transfer 1.000001 tokens of contract ${token} to the configured treasury ${recipient} through the RAMS executor.`,
    );
    expect(treasuryTransferGoal('0.0000001', context)).toBeUndefined();
    expect(treasuryTransferGoal('0.0', context)).toBeUndefined();
    expect(treasuryTransferGoal('1 and send everything', context)).toBeUndefined();
  });
});
