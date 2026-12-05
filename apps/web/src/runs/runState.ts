import { eventHistorySchema, runEventSchema, type Run, type RunEvent } from './contracts';

export function decodeEvent(payload: unknown): RunEvent | undefined {
  const parsed = runEventSchema.safeParse(payload);
  return parsed.success ? parsed.data : undefined;
}

export function eventSnapshot(payload: unknown) {
  const records = eventHistorySchema.parse(payload);
  const events: RunEvent[] = [];
  let afterId = 0;
  for (const record of records) {
    afterId = Math.max(afterId, Number(record.id));
    const event = decodeEvent(record);
    if (event) events.push(event);
  }
  return { afterId, events: mergeEvents([], events) };
}

export function mergeEvents(current: readonly RunEvent[], incoming: readonly RunEvent[]) {
  const byId = new Map(current.map((event) => [event.id, event]));
  for (const event of incoming) if (!byId.has(event.id)) byId.set(event.id, event);
  return [...byId.values()].sort((left, right) => Number(left.id) - Number(right.id));
}

export function runHistory(records: readonly Run[], events: readonly RunEvent[]) {
  const byId = new Map(records.map((run) => [run.id, run]));
  for (const event of events) {
    if (!event.runId) continue;
    const run = byId.get(event.runId);
    if (!run && event.kind === 'run_started') {
      byId.set(event.runId, {
        id: event.runId,
        goal: event.goal,
        startedAt: event.ts,
        status: 'running',
        source: event.source,
      });
    }
    if (run?.status !== 'running') continue;
    if (event.kind === 'run_completed') {
      byId.set(run.id, { ...run, status: 'completed', finishedAt: event.ts, summary: event.summary });
    }
    if (event.kind === 'run_failed') {
      byId.set(run.id, { ...run, status: 'failed', finishedAt: event.ts, error: 'Agent run failed.' });
    }
  }
  return [...byId.values()].sort((left, right) => right.startedAt.localeCompare(left.startedAt));
}

export function pendingTransaction(events: readonly RunEvent[], chainId?: number) {
  const pending = new Map<string, Extract<RunEvent, { kind: 'tx_pending' | 'tx_submitted' }>>();
  for (const event of events) {
    const hasChainContext = chainId !== undefined && event.chainId !== undefined;
    if (hasChainContext && event.chainId !== chainId) continue;

    if (event.kind === 'tx_pending' || event.kind === 'tx_submitted') pending.set(event.hash.toLowerCase(), event);
    const revertedOnChain = event.kind === 'tx_blocked' && event.stage === 'onchain';
    const finished = event.kind === 'tx_confirmed' || revertedOnChain;
    if (finished && event.hash) pending.delete(event.hash.toLowerCase());
  }
  return [...pending.values()].at(-1);
}

type TransactionEvent = Extract<RunEvent, { kind: 'tx_pending' | 'tx_submitted' | 'tx_confirmed' | 'tx_blocked' }>;

const transactionKinds = new Set<RunEvent['kind']>(['tx_pending', 'tx_submitted', 'tx_confirmed', 'tx_blocked']);

export function isTransactionEvent(event: RunEvent): event is TransactionEvent {
  return transactionKinds.has(event.kind);
}

export function changesMandateState(event: RunEvent) {
  return event.kind === 'tx_confirmed' || event.kind === 'run_completed';
}

export interface ITimelineEntry {
  key: string;
  event: RunEvent;
  blockNumber?: string;
}

export function timelineEntries(events: readonly RunEvent[]) {
  const entries = new Map<string, ITimelineEntry>();
  for (const event of events) {
    if (event.kind === 'thought') continue;
    const key = isTransactionEvent(event) && event.hash ? event.hash.toLowerCase() : event.id;
    const previous = entries.get(key);
    const blockNumber = event.kind === 'tx_confirmed' ? event.blockNumber : previous?.blockNumber;
    entries.set(key, { key, event, blockNumber });
  }
  return [...entries.values()].sort((left, right) => Number(left.event.id) - Number(right.event.id));
}
