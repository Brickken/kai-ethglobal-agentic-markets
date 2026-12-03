import { kaiEventSchema, type KaiEvent, type KaiEventInput } from '@kai/shared';
import { MemoryEventStore, type EventStore } from './store.ts';

export type EventListener = (event: KaiEvent) => void;

export interface HistoryQuery {
  afterId?: number | undefined;
  runId?: string | undefined;
  limit?: number | undefined;
}

/** In-process pub/sub for agent events, backed by a store. Ids are monotonic integers (as strings). */
export class EventBus {
  private events: KaiEvent[];
  private seq: number;
  private readonly listeners = new Set<EventListener>();

  constructor(
    private readonly store: EventStore = new MemoryEventStore(),
    private readonly maxInMemory = 5000,
  ) {
    const loaded = store.load();
    this.events = loaded.slice(-maxInMemory);
    this.seq = loaded.reduce((max, event) => Math.max(max, Number(event.id) || 0), 0);
  }

  publish(input: KaiEventInput): KaiEvent {
    const event = kaiEventSchema.parse({ ...input, id: String(++this.seq), ts: new Date().toISOString() });
    this.store.append(event);
    this.events.push(event);
    if (this.events.length > this.maxInMemory) {
      this.events.shift();
    }
    for (const listener of this.listeners) {
      listener(event);
    }
    return event;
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
