import { describe, expect, it } from 'vitest';
import { auditEvents, hasCorrelatedDemoEvidence, type RunEvidence } from '@/audit/evidence';
import { runEventSchema } from '@/runs/contracts';

const okHash = `0x${'11'.repeat(32)}` as const;
const revertHash = `0x${'22'.repeat(32)}` as const;
const topicId = '0.0.123';
const token = '0x0000000000000000000000000000000000000011';
const recipient = '0x0000000000000000000000000000000000000022';
const common = { runId: 'run-1', chainId: 296, ts: '2026-12-04T15:00:00.000Z' };
const report: RunEvidence = {
  runId: common.runId,
  chainId: common.chainId,
  readyForSubmission: true,
  checks: [],
  authorized: {
    runId: common.runId,
    hash: okHash,
    blockNumber: '100',
    receiptStatus: 'success',
    hcs: { topicId, sequenceNumber: '1' },
  },
  rejected: {
    runId: common.runId,
    hash: revertHash,
    blockNumber: '101',
    receiptStatus: 'reverted',
    reason: 'OVER_TX_CAP',
    reasonSource: 'onchain_revert_data',
    hcs: { topicId, sequenceNumber: '2' },
  },
};
const success = {
  id: '1',
  kind: 'tx_confirmed',
  hash: okHash,
  status: 'success',
  blockNumber: '100',
  token,
  recipient,
};
const revert = {
  id: '2',
  kind: 'tx_confirmed',
  hash: revertHash,
  status: 'reverted',
  blockNumber: '101',
  token,
  recipient,
};
const blocked = {
  id: '3',
  kind: 'tx_blocked',
  stage: 'onchain',
  target: token,
  action: '0xa9059cbb',
  hash: revertHash,
  reason: 'OVER_TX_CAP',
  reasonSource: 'onchain_revert_data',
};
const published = { kind: 'audit_published', topicId };
const firstMessage = {
  ...published,
  id: '4',
  hash: okHash,
  sequenceNumber: '1',
  sourceEventId: '1',
  outcome: 'executed',
  auditKey: 'tx-1',
};
const secondMessage = {
  ...published,
  id: '5',
  hash: revertHash,
  sequenceNumber: '2',
  sourceEventId: '3',
  outcome: 'reverted',
  auditKey: 'tx-2',
};
const events = [success, revert, blocked, firstMessage, secondMessage];
const parse = (input: unknown[]) => input.map((event) => runEventSchema.parse({ ...common, ...(event as object) }));

describe('run evidence correlation', () => {
  it('correlates receipts and HCS messages on the same chain, run and hashes', () => {
    expect(hasCorrelatedDemoEvidence(report, parse(events), 296)).toBe(true);
    expect(hasCorrelatedDemoEvidence(report, parse(events), 31337)).toBe(false);
  });

  it('rejects a receipt for a different hash, even if the server marks the report ready', () => {
    const unrelated = { ...revert, hash: `0x${'33'.repeat(32)}` };
    expect(
      hasCorrelatedDemoEvidence(report, parse([success, unrelated, blocked, firstMessage, secondMessage]), 296),
    ).toBe(false);
  });

  it('requires a published HCS outcome for the matching transaction', () => {
    const wrongOutcome = { ...secondMessage, outcome: 'blocked' };
    expect(hasCorrelatedDemoEvidence(report, parse([success, revert, blocked, firstMessage, wrongOutcome]), 296)).toBe(
      false,
    );
    expect(auditEvents(parse([...events, { ...secondMessage, id: '6' }])).map((event) => event.id)).toEqual(['4', '6']);
  });
});
