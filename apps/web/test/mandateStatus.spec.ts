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

describe('mandate start', () => {
  const scheduled = { ...mandate, validFrom: 50 };

  it('is not yet valid before the on-chain start', () => {
    expect(mandateStatus(scheduled, 49)).toBe('Not yet valid');
    expect(mandateStatus({ ...scheduled, validUntil: NO_MANDATE_EXPIRY }, 49)).toBe('Not yet valid');
  });
  it('becomes valid at the start timestamp', () => {
    expect(mandateStatus(scheduled, 50)).toBe('Recorded');
  });
  it('does not infer the start without a verified chain timestamp', () => {
    expect(mandateStatus(scheduled, undefined)).toBe('Recorded (expiry unverified)');
  });
  it('keeps revoked and frozen ahead of the start check', () => {
    expect(mandateStatus({ ...scheduled, revoked: true }, 49)).toBe('Revoked');
    expect(mandateStatus({ ...scheduled, agentFrozen: true }, 49)).toBe('Frozen');
  });
});
