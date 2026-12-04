import { NO_MANDATE_EXPIRY } from '@kai/shared';
import { describe, expect, it } from 'vitest';
import { mandateStatus } from '@/dashboard/mandateStatus';

const mandate = { revoked: false, agentFrozen: false, principalFrozen: false, validUntil: 100 };

describe('mandate expiry', () => {
  it('expires only after the on-chain deadline', () => {
    expect(mandateStatus(mandate, 100)).toBe('Recorded');
    expect(mandateStatus(mandate, 101)).toBe('Expired');
  });
  it('recognizes the unlimited timestamp', () => {
    expect(mandateStatus({ ...mandate, validUntil: NO_MANDATE_EXPIRY }, undefined)).toBe('Recorded');
  });
  it('does not infer expiry without a verified chain timestamp', () => {
    expect(mandateStatus(mandate, undefined)).toBe('Recorded (expiry unverified)');
  });
});
