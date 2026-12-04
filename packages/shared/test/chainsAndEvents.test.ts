import { describe, expect, it } from 'vitest';
import {
  hcsMessageMirrorUrl,
  hcsTopicExplorerUrl,
  hederaMirrorNodeUrl,
  kaiEventSchema,
  txExplorerUrl,
} from '../src/index';

const hash = `0x${'ab'.repeat(32)}` as const;
const addr = '0x000000000000000000000000000000000000dEaD' as const;

describe('chain explorer helpers', () => {
  it('uses /transaction/ for Hedera Testnet HashScan and /tx/ for Sepolia', () => {
    expect(txExplorerUrl(296, hash)).toBe(`https://hashscan.io/testnet/transaction/${hash}`);
    expect(txExplorerUrl(11155111, hash)).toBe(`https://sepolia.etherscan.io/tx/${hash}`);
    expect(txExplorerUrl(31337, hash)).toBeUndefined();
  });

  it('builds Hedera Mirror Node and HCS explorer URLs only for Hedera Testnet', () => {
    expect(hederaMirrorNodeUrl(296)).toBe('https://testnet.mirrornode.hedera.com');
    expect(hederaMirrorNodeUrl(11155111)).toBeUndefined();
    expect(hcsTopicExplorerUrl(296, '0.0.123456')).toBe('https://hashscan.io/testnet/topic/0.0.123456');
    expect(hcsTopicExplorerUrl(31337, '0.0.123456')).toBeUndefined();
    expect(hcsMessageMirrorUrl(296, '0.0.123456', '7')).toBe(
      'https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.123456/messages/7',
    );
    expect(hcsMessageMirrorUrl(11155111, '0.0.123456', '7')).toBeUndefined();
  });
});

describe('kaiEventSchema evidence and audit extensions', () => {
  it('validates enriched tx_blocked with reasonSource, cap, amount and treasury balance', () => {
    const parsed = kaiEventSchema.parse({
      id: '12',
      ts: '2026-12-04T12:00:00.000Z',
      runId: 'run-1',
      chainId: 296,
      kind: 'tx_blocked',
      stage: 'onchain',
      target: addr,
      action: '0xa9059cbb',
      reason: 'OVER_TX_CAP',
      reasonSource: 'onchain_revert_data',
      rawRevertData: '0xdeadbeef',
      hash,
      explorerUrl: `https://hashscan.io/testnet/transaction/${hash}`,
      token: addr,
      tokenSymbol: 'DEMO',
      tokenDecimals: 8,
      recipient: addr,
      amount: '150000000000',
      amountFormatted: '1500',
      perTransactionCap: '100000000000',
      perTransactionCapFormatted: '1000',
      treasuryBalance: '10000000000',
      treasuryBalanceFormatted: '100',
    });
    expect(parsed.kind).toBe('tx_blocked');
  });

  it('validates audit_published and audit_failed events', () => {
    const published = kaiEventSchema.parse({
      id: '13',
      ts: '2026-12-04T12:00:01.000Z',
      runId: 'run-1',
      chainId: 296,
      kind: 'audit_published',
      auditKey: `tx:${hash}`,
      sourceEventId: '12',
      outcome: 'reverted',
      hash,
      reason: 'OVER_TX_CAP',
      reasonSource: 'onchain_revert_data',
      topicId: '0.0.123456',
      sequenceNumber: '4',
      hcsTransactionId: '0.0.1000@1700000000.000000000',
      topicExplorerUrl: 'https://hashscan.io/testnet/topic/0.0.123456',
      messageMirrorUrl: 'https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.123456/messages/4',
    });
    expect(published.kind).toBe('audit_published');

    const failed = kaiEventSchema.parse({
      id: '14',
      ts: '2026-12-04T12:00:02.000Z',
      runId: 'run-1',
      chainId: 296,
      kind: 'audit_failed',
      auditKey: `tx:${hash}`,
      sourceEventId: '12',
      outcome: 'reverted',
      hash,
      topicId: '0.0.123456',
      attempts: 3,
      error: 'HCS unavailable',
    });
    expect(failed.kind).toBe('audit_failed');
  });
});
