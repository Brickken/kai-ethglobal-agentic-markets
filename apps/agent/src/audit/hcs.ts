import { Client, PrivateKey, TopicId, TopicMessageSubmitTransaction } from '@hiero-ledger/sdk';
import {
  hcsMessageMirrorUrl,
  hcsTopicExplorerUrl,
  type AuditOutcome,
  type KaiEvent,
  type RevertReasonSource,
} from '@kai/shared';
import type { Address, Hex } from 'viem';
import type { EventBus } from '../events/bus.ts';
import { errorMessage } from '../json.ts';
import type { Logger } from '../logger.ts';

export interface HcsAuditPayload {
  schema: 'kai.audit.v1';
  auditKey: string;
  chainId?: number | undefined;
  runId?: string | undefined;
  sourceEventId: string;
  ts: string;
  outcome: AuditOutcome;
  stage: 'onchain' | 'preflight' | 'simulation';
  target?: Address | undefined;
  action?: Hex | undefined;
  txHash?: Hex | undefined;
  explorerUrl?: string | undefined;
  token?: Address | undefined;
  tokenSymbol?: string | undefined;
  tokenDecimals?: number | undefined;
  recipient?: Address | undefined;
  amount?: string | undefined;
  amountFormatted?: string | undefined;
  perTransactionCap?: string | null | undefined;
  perTransactionCapFormatted?: string | null | undefined;
  treasuryBalance?: string | undefined;
  treasuryBalanceFormatted?: string | undefined;
  reason?: string | undefined;
  reasonSource?: RevertReasonSource | undefined;
}

export interface HcsReceipt {
  topicId: string;
  sequenceNumber: string;
  transactionId?: string | undefined;
  consensusTimestamp?: string | undefined;
}

export interface HcsPublisher {
  readonly topicId: string;
  publish(payload: HcsAuditPayload): Promise<HcsReceipt>;
  close?(): void;
}

export interface HcsRetrySummary {
  attempted: number;
  published: number;
  failed: number;
  remaining: number;
}

interface PendingAuditRecord {
  payload: HcsAuditPayload;
  runId?: string | undefined;
  chainId?: number | undefined;
  hash?: Hex | undefined;
  reason?: string | undefined;
  reasonSource?: RevertReasonSource | undefined;
}

/** Parses DER, ECDSA hex (0x-prefixed or raw 64-hex), or ED25519 Hedera operator keys. */
export function parseHederaPrivateKey(raw: string): PrivateKey {
  const trimmed = raw.trim();
  if (/^302e020100300506032b6570/i.test(trimmed) || /^3030020100300706052b8104000a/i.test(trimmed)) {
    return PrivateKey.fromStringDer(trimmed);
  }
  if (/^0x[0-9a-fA-F]{64}$/.test(trimmed)) {
    return PrivateKey.fromStringECDSA(trimmed.slice(2));
  }
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return PrivateKey.fromStringECDSA(trimmed);
  }
  return PrivateKey.fromStringDer(trimmed);
}

/** Live Hedera Consensus Service publisher backed by @hiero-ledger/sdk. */
export class HieroHcsPublisher implements HcsPublisher {
  readonly topicId: string;
  private readonly client: Client;

  constructor(options: { topicId: string; operatorId: string; operatorKey: string; network?: 'testnet' | 'mainnet' }) {
    this.topicId = options.topicId;
    this.client = options.network === 'mainnet' ? Client.forMainnet() : Client.forTestnet();
    this.client.setOperator(options.operatorId, parseHederaPrivateKey(options.operatorKey));
  }

  async publish(payload: HcsAuditPayload): Promise<HcsReceipt> {
    const message = JSON.stringify(payload);
    const tx = new TopicMessageSubmitTransaction().setTopicId(TopicId.fromString(this.topicId)).setMessage(message);
    const response = await tx.execute(this.client);
    const receipt = await response.getReceipt(this.client);
    const sequenceNumber = receipt.topicSequenceNumber?.toString();
    if (!sequenceNumber) {
      throw new Error('HCS receipt did not include a topic sequence number.');
    }
    return {
      topicId: this.topicId,
      sequenceNumber,
      transactionId: response.transactionId.toString(),
    };
  }

  close(): void {
    this.client.close();
  }
}

function compact<T extends object>(obj: T): T {
  return Object.fromEntries(Object.entries(obj).filter(([, value]) => value !== undefined)) as T;
}

/**
 * Extracts a structured HCS audit record from a final execution outcome event.
 * Raw prompts, goals and private inputs are intentionally excluded.
 */
export function buildAuditRecord(event: KaiEvent): PendingAuditRecord | undefined {
  if (event.kind === 'tx_confirmed' && event.status === 'success') {
    const auditKey = `tx:${event.hash.toLowerCase()}`;
    return {
      runId: event.runId,
      chainId: event.chainId,
      hash: event.hash,
      payload: compact<HcsAuditPayload>({
        schema: 'kai.audit.v1',
        auditKey,
        chainId: event.chainId,
        runId: event.runId,
        sourceEventId: event.id,
        ts: event.ts,
        outcome: 'executed',
        stage: 'onchain',
        target: event.target,
        action: event.action,
        txHash: event.hash,
        explorerUrl: event.explorerUrl,
        token: event.token,
        tokenSymbol: event.tokenSymbol,
        tokenDecimals: event.tokenDecimals,
        recipient: event.recipient,
        amount: event.amount,
        amountFormatted: event.amountFormatted,
        perTransactionCap: event.perTransactionCap,
        perTransactionCapFormatted: event.perTransactionCapFormatted,
        treasuryBalance: event.treasuryBalance,
        treasuryBalanceFormatted: event.treasuryBalanceFormatted,
      }),
    };
  }

  if (event.kind === 'tx_blocked') {
    const isOnchain = event.stage === 'onchain' && Boolean(event.hash);
    const auditKey = isOnchain && event.hash ? `tx:${event.hash.toLowerCase()}` : `event:${event.id}`;
    const outcome: AuditOutcome = isOnchain ? 'reverted' : 'blocked';
    return {
      runId: event.runId,
      chainId: event.chainId,
      hash: event.hash,
      reason: event.reason,
      reasonSource: event.reasonSource,
      payload: compact<HcsAuditPayload>({
        schema: 'kai.audit.v1',
        auditKey,
        chainId: event.chainId,
        runId: event.runId,
        sourceEventId: event.id,
        ts: event.ts,
        outcome,
        stage: event.stage,
        target: event.target,
        action: event.action,
        txHash: event.hash,
        explorerUrl: event.explorerUrl,
        token: event.token,
        tokenSymbol: event.tokenSymbol,
        tokenDecimals: event.tokenDecimals,
        recipient: event.recipient,
        amount: event.amount,
        amountFormatted: event.amountFormatted,
        perTransactionCap: event.perTransactionCap,
        perTransactionCapFormatted: event.perTransactionCapFormatted,
        treasuryBalance: event.treasuryBalance,
        treasuryBalanceFormatted: event.treasuryBalanceFormatted,
        reason: event.reason,
        reasonSource: event.reasonSource,
      }),
    };
  }

  return undefined;
}

/**
 * Asynchronously publishes final execution outcomes from EventBus to Hedera Consensus Service (HCS).
 * Completely decoupled from ExecutionService: retrying HCS publication can never trigger a second transfer.
 */
export class HcsAuditService {
  private readonly published = new Set<string>();
  private readonly pending = new Map<string, PendingAuditRecord>();
  private readonly inFlight = new Set<string>();
  private queue: Promise<void> = Promise.resolve();
  private unsubscribe: (() => void) | undefined;
  private readonly maxAttempts: number;
  private readonly retryBaseDelayMs: number;
  private readonly hcsChainId: number;

  constructor(
    private readonly deps: {
      bus: EventBus;
      publisher: HcsPublisher;
      logger: Logger;
      /** Chain ID used for HashScan/Mirror Node HCS links (defaults to 296 Hedera Testnet). */
      hcsChainId?: number;
      maxAttempts?: number;
      retryBaseDelayMs?: number;
    },
  ) {
    this.hcsChainId = deps.hcsChainId ?? 296;
    this.maxAttempts = Math.max(1, deps.maxAttempts ?? 3);
    this.retryBaseDelayMs = deps.retryBaseDelayMs ?? 500;
    this.rehydrate();
  }

  get topicId(): string {
    return this.deps.publisher.topicId;
  }

  get topicExplorerUrl(): string | undefined {
    return hcsTopicExplorerUrl(this.hcsChainId, this.topicId);
  }

  pendingCount(): number {
    return this.pending.size;
  }

  start(): () => void {
    if (this.unsubscribe) {
      return () => this.stop();
    }
    this.unsubscribe = this.deps.bus.subscribe((event) => {
      if (event.kind === 'audit_published') {
        this.published.add(event.auditKey);
        this.pending.delete(event.auditKey);
        return;
      }
      const record = buildAuditRecord(event);
      if (!record) return;
      this.enqueue(record);
    });
    return () => this.stop();
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.deps.publisher.close?.();
  }

  /** Retries only unpublished HCS audit records without touching chain execution or wallet signers. */
  async retryPending(): Promise<HcsRetrySummary> {
    await this.flush();
    const records = [...this.pending.values()];
    let published = 0;
    let failed = 0;
    for (const record of records) {
      const ok = await this.publishOne(record);
      if (ok) {
        published++;
      } else {
        failed++;
      }
    }
    return {
      attempted: records.length,
      published,
      failed,
      remaining: this.pending.size,
    };
  }

  async flush(): Promise<void> {
    await this.queue;
  }

  private rehydrate(): void {
    const history = this.deps.bus.history();
    for (const event of history) {
      if (event.kind === 'audit_published') {
        this.published.add(event.auditKey);
      }
    }
    for (const event of history) {
      const record = buildAuditRecord(event);
      if (record && !this.published.has(record.payload.auditKey)) {
        this.pending.set(record.payload.auditKey, record);
      }
    }
  }

  private enqueue(record: PendingAuditRecord): void {
    const key = record.payload.auditKey;
    if (this.published.has(key) || this.inFlight.has(key)) {
      return;
    }
    this.pending.set(key, record);
    this.inFlight.add(key);
    this.queue = this.queue
      .then(async () => {
        try {
          await this.publishOne(record);
        } finally {
          this.inFlight.delete(key);
        }
      })
      .catch(() => {
        this.inFlight.delete(key);
      });
  }

  private async publishOne(record: PendingAuditRecord): Promise<boolean> {
    const key = record.payload.auditKey;
    if (this.published.has(key)) {
      this.pending.delete(key);
      return true;
    }

    let lastError = 'Unknown HCS publish error';
    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      try {
        const receipt = await this.deps.publisher.publish(record.payload);
        this.published.add(key);
        this.pending.delete(key);
        const topicUrl = hcsTopicExplorerUrl(this.hcsChainId, receipt.topicId);
        const mirrorUrl = hcsMessageMirrorUrl(this.hcsChainId, receipt.topicId, receipt.sequenceNumber);
        this.deps.bus.publish({
          kind: 'audit_published',
          runId: record.runId,
          chainId: record.chainId,
          auditKey: key,
          sourceEventId: record.payload.sourceEventId,
          outcome: record.payload.outcome,
          ...(record.hash ? { hash: record.hash } : {}),
          ...(record.reason ? { reason: record.reason } : {}),
          ...(record.reasonSource ? { reasonSource: record.reasonSource } : {}),
          topicId: receipt.topicId,
          sequenceNumber: receipt.sequenceNumber,
          ...(receipt.transactionId ? { hcsTransactionId: receipt.transactionId } : {}),
          ...(receipt.consensusTimestamp ? { consensusTimestamp: receipt.consensusTimestamp } : {}),
          ...(topicUrl ? { topicExplorerUrl: topicUrl } : {}),
          ...(mirrorUrl ? { messageMirrorUrl: mirrorUrl } : {}),
        });
        return true;
      } catch (error) {
        lastError = errorMessage(error);
        this.deps.logger.warn(
          { auditKey: key, attempt, maxAttempts: this.maxAttempts, err: error },
          'HCS publish failed',
        );
        if (attempt < this.maxAttempts && this.retryBaseDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, this.retryBaseDelayMs * 2 ** (attempt - 1)));
        }
      }
    }

    try {
      this.deps.bus.publish({
        kind: 'audit_failed',
        runId: record.runId,
        chainId: record.chainId,
        auditKey: key,
        sourceEventId: record.payload.sourceEventId,
        outcome: record.payload.outcome,
        ...(record.hash ? { hash: record.hash } : {}),
        topicId: this.topicId,
        attempts: this.maxAttempts,
        error: lastError,
      });
    } catch {
      this.deps.logger.warn({ auditKey: key }, 'Could not record audit_failed event');
    }
    return false;
  }
}
