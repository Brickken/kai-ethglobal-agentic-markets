import { describe, expect, it } from 'vitest';
import { getAddress, type Hex } from 'viem';
import { kaiEventSchema, type KaiEvent } from '@kai/shared';
import { collectDemoEvidence, formatEvidenceMarkdown } from '../src/audit/evidence.ts';

const AGENT = getAddress('0x00000000000000000000000000000000000000a1');
const PRINCIPAL = getAddress('0x00000000000000000000000000000000000000b2');
const TOKEN = getAddress('0x000000000000000000000000000000000006f89a');
const TREASURY = getAddress('0x000000000000000000000000000000000000dEaD');
const HASH_OK: Hex = `0x${'11'.repeat(32)}`;
const HASH_REVERT: Hex = `0x${'cd'.repeat(32)}`;
const HASH_OTHER_REVERT: Hex = `0x${'ab'.repeat(32)}`;
const TOPIC_ID = '0.0.123456';

function sampleEvents(overrides?: {
  reasonSource?: 'onchain_revert_data' | 'receipt_status';
  includeHcs?: boolean;
}): KaiEvent[] {
  const source = overrides?.reasonSource ?? 'onchain_revert_data';
  const includeHcs = overrides?.includeHcs ?? true;
  const raw: unknown[] = [
    {
      id: '1',
      ts: '2026-12-04T16:00:00.000Z',
      runId: 'run-hedera-1',
      chainId: 296,
      kind: 'run_started',
      goal: 'Send 100 hDEMO to treasury, then attempt 1500 hDEMO.',
      agent: AGENT,
      principal: PRINCIPAL,
    },
    {
      id: '2',
      ts: '2026-12-04T16:00:05.000Z',
      runId: 'run-hedera-1',
      chainId: 296,
      kind: 'tx_confirmed',
      hash: HASH_OK,
      blockNumber: '100',
      status: 'success',
      explorerUrl: `https://hashscan.io/testnet/transaction/${HASH_OK}`,
      token: TOKEN,
      tokenSymbol: 'hDEMO',
      tokenDecimals: 8,
      recipient: TREASURY,
      amount: '10000000000',
      amountFormatted: '100',
      perTransactionCap: '100000000000',
      perTransactionCapFormatted: '1000',
      treasuryBalance: '10000000000',
      treasuryBalanceFormatted: '100',
    },
    {
      id: '3',
      ts: '2026-12-04T16:00:10.000Z',
      runId: 'run-hedera-1',
      chainId: 296,
      kind: 'tx_confirmed',
      hash: HASH_REVERT,
      blockNumber: '101',
      status: 'reverted',
      explorerUrl: `https://hashscan.io/testnet/transaction/${HASH_REVERT}`,
      token: TOKEN,
      tokenSymbol: 'hDEMO',
      tokenDecimals: 8,
      recipient: TREASURY,
      amount: '150000000000',
      amountFormatted: '1500',
      perTransactionCap: '100000000000',
      perTransactionCapFormatted: '1000',
      treasuryBalance: '10000000000',
      treasuryBalanceFormatted: '100',
    },
    {
      id: '4',
      ts: '2026-12-04T16:00:11.000Z',
      runId: 'run-hedera-1',
      chainId: 296,
      kind: 'tx_blocked',
      stage: 'onchain',
      target: TOKEN,
      action: '0xa9059cbb',
      reason: source === 'receipt_status' ? 'REVERTED' : 'OVER_TX_CAP',
      reasonSource: source,
      rawRevertData: source === 'onchain_revert_data' ? '0xdeadbeef' : undefined,
      hash: HASH_REVERT,
      explorerUrl: `https://hashscan.io/testnet/transaction/${HASH_REVERT}`,
      token: TOKEN,
      tokenSymbol: 'hDEMO',
      tokenDecimals: 8,
      recipient: TREASURY,
      amount: '150000000000',
      amountFormatted: '1500',
      perTransactionCap: '100000000000',
      perTransactionCapFormatted: '1000',
      treasuryBalance: '10000000000',
      treasuryBalanceFormatted: '100',
    },
  ];
  if (includeHcs) {
    raw.push(
      {
        id: '5',
        ts: '2026-12-04T16:00:12.000Z',
        runId: 'run-hedera-1',
        chainId: 296,
        kind: 'audit_published',
        auditKey: `tx:${HASH_OK}`,
        sourceEventId: '2',
        outcome: 'executed',
        hash: HASH_OK,
        topicId: TOPIC_ID,
        sequenceNumber: '1',
        topicExplorerUrl: `https://hashscan.io/testnet/topic/${TOPIC_ID}`,
        messageMirrorUrl: `https://testnet.mirrornode.hedera.com/api/v1/topics/${TOPIC_ID}/messages/1`,
      },
      {
        id: '6',
        ts: '2026-12-04T16:00:13.000Z',
        runId: 'run-hedera-1',
        chainId: 296,
        kind: 'audit_published',
        auditKey: `tx:${HASH_REVERT}`,
        sourceEventId: '4',
        outcome: 'reverted',
        hash: HASH_REVERT,
        reason: 'OVER_TX_CAP',
        reasonSource: 'onchain_revert_data',
        topicId: TOPIC_ID,
        sequenceNumber: '2',
        topicExplorerUrl: `https://hashscan.io/testnet/topic/${TOPIC_ID}`,
        messageMirrorUrl: `https://testnet.mirrornode.hedera.com/api/v1/topics/${TOPIC_ID}/messages/2`,
      },
    );
  }
  return raw.map((item) => kaiEventSchema.parse(item));
}

describe('collectDemoEvidence', () => {
  it('marks a complete Hedera Testnet demo run ready for submission and formats markdown', () => {
    const report = collectDemoEvidence(sampleEvents());
    expect(report.readyForSubmission).toBe(true);
    expect(report.checks.every((check) => check.pass)).toBe(true);
    expect(report.authorized?.hcs?.sequenceNumber).toBe('1');
    expect(report.rejected?.hcs?.sequenceNumber).toBe('2');

    const md = formatEvidenceMarkdown(report);
    expect(md).toContain('Submission readiness:** READY');
    expect(md).toContain(`https://hashscan.io/testnet/transaction/${HASH_OK}`);
    expect(md).toContain(`https://hashscan.io/testnet/transaction/${HASH_REVERT}`);
    expect(md).toContain('OVER_TX_CAP (onchain_revert_data)');
    expect(md).toContain(`https://testnet.mirrornode.hedera.com/api/v1/topics/${TOPIC_ID}/messages/2`);
  });

  it.each([{ hash: HASH_OTHER_REVERT }, { chainId: 11155111 }, { runId: 'unrelated-run' }])(
    'does not use a reverted receipt with different transaction identity %o',
    (overrides) => {
      const events = sampleEvents().map((event) =>
        event.kind === 'tx_confirmed' && event.status === 'reverted' ? { ...event, ...overrides } : event,
      );

      const report = collectDemoEvidence(events, 'run-hedera-1');

      expect(report.readyForSubmission).toBe(false);
      expect(report.rejected).toBeUndefined();
      expect(report.checks.find((check) => check.name === 'reverted_receipt')).toMatchObject({
        pass: false,
        detail: expect.stringContaining(HASH_REVERT),
      });
    },
  );

  it('uses the matching receipt block when another revert appears first', () => {
    const events = sampleEvents().flatMap((event) =>
      event.kind === 'tx_confirmed' && event.status === 'reverted'
        ? [
            { ...event, hash: HASH_OTHER_REVERT, blockNumber: '99' },
            { ...event, hash: `0x${event.hash.slice(2).toUpperCase()}` as Hex },
          ]
        : [event],
    );
    const report = collectDemoEvidence(events);

    expect(report.readyForSubmission).toBe(true);
    expect(report.rejected).toMatchObject({ hash: HASH_REVERT, blockNumber: '101' });
  });

  it('rejects readiness when revert is only a generic receipt_status or HCS records are missing', () => {
    const genericRevert = collectDemoEvidence(sampleEvents({ reasonSource: 'receipt_status' }));
    expect(genericRevert.readyForSubmission).toBe(false);
    expect(genericRevert.checks.find((c) => c.name === 'attributable_over_tx_cap')?.pass).toBe(false);

    const noHcs = collectDemoEvidence(sampleEvents({ includeHcs: false }));
    expect(noHcs.readyForSubmission).toBe(false);
    expect(noHcs.checks.find((c) => c.name === 'hcs_audit_trail_both')?.pass).toBe(false);
  });
});
