import { kaiEventSchema, type KaiEvent, type KaiEventInput } from '@kai/shared';
import { MemoryEventStore, type EventStore } from './store.ts';

export type EventListener = (event: KaiEvent) => void;

export type PendingTransaction = Extract<KaiEvent, { kind: 'tx_pending' | 'tx_submitted' }>;
export type ConfirmedTransaction = Extract<KaiEvent, { kind: 'tx_confirmed' }>;

export interface UnexplainedRevertedTransaction {
  confirmed: ConfirmedTransaction;
  submitted?: PendingTransaction | undefined;
}

export interface HistoryQuery {
  afterId?: number | undefined;
  runId?: string | undefined;
  limit?: number | undefined;
}

/** In-process pub/sub for agent events, backed by a store. Ids are monotonic integers (as strings). */
export class EventBus {
  private events: KaiEvent[];
  private seq: number;
  private readonly pending = new Map<string, PendingTransaction>();
  private readonly submittedByHash = new Map<string, PendingTransaction>();
  private readonly unexplainedReverts = new Map<string, UnexplainedRevertedTransaction>();
  private readonly listeners = new Set<EventListener>();

  constructor(
    private readonly store: EventStore = new MemoryEventStore(),
    private readonly maxInMemory = 5000,
  ) {
    const loaded = store.load();
    for (const event of loaded) this.trackTransaction(event);
    this.events = loaded.slice(-maxInMemory);
    this.seq = loaded.reduce((max, event) => Math.max(max, Number(event.id) || 0), 0);
  }

  publish(input: KaiEventInput): KaiEvent {
    const event = kaiEventSchema.parse({ ...input, id: String(++this.seq), ts: new Date().toISOString() });
    this.store.append(event);
    this.trackTransaction(event);
    this.events.push(event);
    if (this.events.length > this.maxInMemory) {
      this.events.shift();
    }
    for (const listener of this.listeners) {
      listener(event);
    }
    return event;
  }

  pendingTransaction(chainId: number): PendingTransaction | undefined {
    return [...this.pending.values()].find((event) => event.chainId === chainId);
  }

  /**
   * Returns a reverted tx_confirmed that has not yet emitted a matching on-chain tx_blocked event
   * (for example after a crash between confirming the receipt and recording the revert explanation).
   */
  unexplainedRevertedTransaction(chainId: number): UnexplainedRevertedTransaction | undefined {
    return [...this.unexplainedReverts.values()].find((entry) => entry.confirmed.chainId === chainId);
  }

  private trackTransaction(event: KaiEvent): void {
    if (event.kind === 'tx_pending' || event.kind === 'tx_submitted') {
      const key = event.hash.toLowerCase();
      this.pending.set(key, event);
      this.submittedByHash.set(key, event);
    } else if (event.kind === 'tx_confirmed') {
      const key = event.hash.toLowerCase();
      this.pending.delete(key);
      if (event.status === 'reverted') {
        this.unexplainedReverts.set(key, { confirmed: event, submitted: this.submittedByHash.get(key) });
      }
    } else if (event.kind === 'tx_blocked' && event.hash) {
      this.unexplainedReverts.delete(event.hash.toLowerCase());
    }
  }

  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  history(query: HistoryQuery = {}): KaiEvent[] {
    const rawAfterId = query.afterId ?? 0;
    const afterId = Number.isFinite(rawAfterId) && rawAfterId > 0 ? Math.floor(rawAfterId) : 0;
    const matching = this.events.filter(
      (event) => Number(event.id) > afterId && (query.runId === undefined || event.runId === query.runId),
    );
    if (query.limit === undefined) {
      return matching;
    }
    if (!Number.isFinite(query.limit) || query.limit <= 0) {
      return [];
    }
    return matching.slice(-Math.floor(query.limit));
  }
}
