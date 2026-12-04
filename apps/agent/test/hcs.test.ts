import { describe, expect, it, vi } from 'vitest';
import { getAddress, type Hex } from 'viem';
import { HcsAuditService, type HcsAuditPayload, type HcsPublisher } from '../src/audit/hcs.ts';
import { EventBus } from '../src/events/bus.ts';
import { MemoryEventStore } from '../src/events/store.ts';
import { createLogger } from '../src/logger.ts';

const TARGET = getAddress('0x2222222222222222222222222222222222222222');
const TREASURY = getAddress('0x000000000000000000000000000000000000dEaD');
const HASH_OK: Hex = `0x${'11'.repeat(32)}`;
const HASH_REVERT: Hex = `0x${'22'.repeat(32)}`;
const TOPIC_ID = '0.0.998877';

describe('HcsAuditService', () => {
  it('publishes confirmed, on-chain reverted, and preflight blocked outcomes asynchronously with HCS references', async () => {
    const bus = new EventBus();
    const publishedPayloads: HcsAuditPayload[] = [];
    let seq = 0;
    const publisher: HcsPublisher = {
      topicId: TOPIC_ID,
      publish: vi.fn(async (payload) => {
        publishedPayloads.push(payload);
        seq++;
        return {
          topicId: TOPIC_ID,
          sequenceNumber: String(seq),
          transactionId: `0.0.1000@1700000000.00000000${seq}`,
        };
      }),
    };

    const audit = new HcsAuditService({
      bus,
      publisher,
      logger: createLogger('silent'),
      retryBaseDelayMs: 0,
    });
    const stop = audit.start();
    try {
      // Raw prompt / goal should never appear in HCS messages.
      bus.publish({
        kind: 'run_started',
        runId: 'run-1',
        chainId: 296,
        goal: 'SECRET_PROMPT_DO_NOT_LEAK',
        agent: TARGET,
        principal: TREASURY,
      });

      // Authorized transfer succeeds on-chain.
      bus.publish({
        kind: 'tx_confirmed',
        runId: 'run-1',
        chainId: 296,
        hash: HASH_OK,
        target: TARGET,
        action: '0xa9059cbb',
        blockNumber: '100',
        status: 'success',
        explorerUrl: `https://hashscan.io/testnet/transaction/${HASH_OK}`,
        token: TARGET,
        tokenSymbol: 'hDEMO',
        tokenDecimals: 8,
        recipient: TREASURY,
        amount: '10000000000',
        amountFormatted: '100',
        perTransactionCap: '100000000000',
        perTransactionCapFormatted: '1000',
        treasuryBalance: '10000000000',
        treasuryBalanceFormatted: '100',
      });

      // Second transfer reverts on-chain: tx_confirmed(reverted) is ignored in favor of tx_blocked(onchain).
      bus.publish({
        kind: 'tx_confirmed',
        runId: 'run-1',
        chainId: 296,
        hash: HASH_REVERT,
        target: TARGET,
        action: '0xa9059cbb',
        blockNumber: '101',
        status: 'reverted',
        explorerUrl: `https://hashscan.io/testnet/transaction/${HASH_REVERT}`,
      });
      bus.publish({
        kind: 'tx_blocked',
        runId: 'run-1',
        chainId: 296,
        stage: 'onchain',
        target: TARGET,
        action: '0xa9059cbb',
        reason: 'OVER_TX_CAP',
        reasonSource: 'onchain_revert_data',
        hash: HASH_REVERT,
        explorerUrl: `https://hashscan.io/testnet/transaction/${HASH_REVERT}`,
        token: TARGET,
        tokenSymbol: 'hDEMO',
        tokenDecimals: 8,
        recipient: TREASURY,
        amount: '150000000000',
        amountFormatted: '1500',
        perTransactionCap: '100000000000',
        perTransactionCapFormatted: '1000',
        treasuryBalance: '10000000000',
        treasuryBalanceFormatted: '100',
      });

      // Preflight block without a transaction hash is also recorded.
      bus.publish({
        kind: 'tx_blocked',
        runId: 'run-2',
        chainId: 296,
        stage: 'preflight',
        target: TARGET,
        action: '0xa9059cbb',
        reason: 'CONSTRAINT_FAILED',
        reasonSource: 'preflight',
      });

      await audit.flush();

      expect(publishedPayloads).toHaveLength(3);
      expect(JSON.stringify(publishedPayloads)).not.toContain('SECRET_PROMPT_DO_NOT_LEAK');
      expect(publishedPayloads[0]).toMatchObject({
        schema: 'kai.audit.v1',
        auditKey: `tx:${HASH_OK}`,
        runId: 'run-1',
        outcome: 'executed',
        txHash: HASH_OK,
        amountFormatted: '100',
        perTransactionCapFormatted: '1000',
        treasuryBalanceFormatted: '100',
      });
      expect(publishedPayloads[1]).toMatchObject({
        schema: 'kai.audit.v1',
        auditKey: `tx:${HASH_REVERT}`,
        runId: 'run-1',
        outcome: 'reverted',
        txHash: HASH_REVERT,
        reason: 'OVER_TX_CAP',
        reasonSource: 'onchain_revert_data',
        amountFormatted: '1500',
        perTransactionCapFormatted: '1000',
        treasuryBalanceFormatted: '100',
      });
      expect(publishedPayloads[2]).toMatchObject({
        runId: 'run-2',
        outcome: 'blocked',
        stage: 'preflight',
        reason: 'CONSTRAINT_FAILED',
      });

      const auditEvents = bus.history().filter((event) => event.kind === 'audit_published');
      expect(auditEvents).toHaveLength(3);
      expect(auditEvents[0]).toMatchObject({
        runId: 'run-1',
        hash: HASH_OK,
        topicId: TOPIC_ID,
        sequenceNumber: '1',
        topicExplorerUrl: `https://hashscan.io/testnet/topic/${TOPIC_ID}`,
        messageMirrorUrl: `https://testnet.mirrornode.hedera.com/api/v1/topics/${TOPIC_ID}/messages/1`,
      });
      expect(auditEvents[1]).toMatchObject({
        runId: 'run-1',
        hash: HASH_REVERT,
        outcome: 'reverted',
        reason: 'OVER_TX_CAP',
        reasonSource: 'onchain_revert_data',
        topicId: TOPIC_ID,
        sequenceNumber: '2',
      });
    } finally {
      stop();
    }
  });

  it('records audit_failed on outage and retries idempotently across restart without duplicating published records', async () => {
    const store = new MemoryEventStore();
    const firstBus = new EventBus(store);
    const failPublisher: HcsPublisher = {
      topicId: TOPIC_ID,
      publish: vi.fn(async () => {
        throw new Error('consensus node timeout');
      }),
    };

    const firstAudit = new HcsAuditService({
      bus: firstBus,
      publisher: failPublisher,
      logger: createLogger('silent'),
      maxAttempts: 2,
      retryBaseDelayMs: 0,
    });
    const stopFirst = firstAudit.start();
    firstBus.publish({
      kind: 'tx_confirmed',
      runId: 'run-outage',
      chainId: 296,
      hash: HASH_OK,
      blockNumber: '10',
      status: 'success',
    });
    await firstAudit.flush();
    stopFirst();

    expect(failPublisher.publish).toHaveBeenCalledTimes(2);
    expect(firstAudit.pendingCount()).toBe(1);
    expect(firstBus.history().at(-1)).toMatchObject({
      kind: 'audit_failed',
      auditKey: `tx:${HASH_OK}`,
      topicId: TOPIC_ID,
      attempts: 2,
    });

    // Restart with a healthy publisher and retry pending HCS audit records.
    const secondBus = new EventBus(store);
    const healthyPublisher: HcsPublisher = {
      topicId: TOPIC_ID,
      publish: vi.fn(async () => ({ topicId: TOPIC_ID, sequenceNumber: '9' })),
    };
    const secondAudit = new HcsAuditService({
      bus: secondBus,
      publisher: healthyPublisher,
      logger: createLogger('silent'),
      retryBaseDelayMs: 0,
    });

    expect(secondAudit.pendingCount()).toBe(1);
    const firstRetry = await secondAudit.retryPending();
    expect(firstRetry).toEqual({ attempted: 1, published: 1, failed: 0, remaining: 0 });
    expect(healthyPublisher.publish).toHaveBeenCalledTimes(1);

    // Calling retryPending again is a strict no-op (idempotent).
    const secondRetry = await secondAudit.retryPending();
    expect(secondRetry).toEqual({ attempted: 0, published: 0, failed: 0, remaining: 0 });
    expect(healthyPublisher.publish).toHaveBeenCalledTimes(1);
  });
});
