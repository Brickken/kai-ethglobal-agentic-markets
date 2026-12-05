import { describe, expect, it } from 'vitest';
import type { RunEvent } from '../src/runs/contracts';
import {
  changesMandateState,
  decodeEvent,
  eventSnapshot,
  mergeEvents,
  pendingTransaction,
  runHistory,
  timelineEntries,
} from '../src/runs/runState';

const address = `0x${'1'.repeat(40)}`;
const hash = `0x${'2'.repeat(64)}`;
const stamp = '2026-01-01T00:00:00.000Z';
const base = { ts: stamp, runId: 'run-1', chainId: 31337 };
const start = {
  ...base,
  id: '1',
  kind: 'run_started',
  goal: 'Send to treasury',
  agent: address,
  principal: address,
} as const;
const submitted = { ...base, id: '9', kind: 'tx_submitted', hash, target: address, action: '0x12345678' } as const;
const confirmed = { ...base, id: '10', kind: 'tx_confirmed', hash, blockNumber: '12', status: 'success' } as const;
const audit = {
  ...base,
  auditKey: 'audit-1',
  sourceEventId: '10',
  outcome: 'executed',
  hash,
  topicId: '0.0.1',
} as const;

function event(input: unknown): RunEvent {
  const parsed = decodeEvent(input);
  if (!parsed) throw new Error('Invalid test event');
  return parsed;
}

describe('run timeline recovery', () => {
  it('orders numeric IDs and deduplicates replayed history', () => {
    const result = mergeEvents([event(confirmed)], [event(submitted), event(start), event(confirmed)]);
    expect(result.map(({ id }) => id)).toEqual(['1', '9', '10']);
  });

  it('replays from the latest cursor even when unsupported event kinds are present', () => {
    const snapshot = eventSnapshot([start, submitted, { ...base, id: '11', kind: 'future_kind' }]);
    expect(snapshot.afterId).toBe(11);
    expect(snapshot.events.map(({ id }) => id)).toEqual(['1', '9']);
  });

  it('retains the Treasury Transfer fields from the extended API', () => {
    expect(
      event({ ...confirmed, tokenSymbol: 'DEMO', amountFormatted: '100', treasuryBalanceFormatted: '100' }),
    ).toMatchObject({ amountFormatted: '100', treasuryBalanceFormatted: '100', tokenSymbol: 'DEMO' });
  });

  it('tracks a pending transaction until its receipt and groups both events by hash', () => {
    const pending = event(submitted);
    const receipt = event(confirmed);
    expect(pendingTransaction([pending])?.hash).toBe(hash);
    expect(pendingTransaction([pending, receipt])).toBeUndefined();
    expect(timelineEntries([pending, receipt])).toEqual([{ key: hash, event: receipt, blockNumber: '12' }]);
  });

  it('does not block a run on a different chain because of an old pending transaction', () => {
    expect(pendingTransaction([event(submitted)], 296)).toBeUndefined();
    expect(pendingTransaction([event(submitted)], 31337)?.hash).toBe(hash);
  });

  it('shows a rejected transfer independently from a confirmed hash', () => {
    const blocked = event({
      ...base,
      id: '11',
      kind: 'tx_blocked',
      stage: 'preflight',
      reason: 'OVER_TX_CAP',
      target: address,
      action: '0x12345678',
      reasonSource: 'preflight',
      perTransactionCapFormatted: '1000',
    });
    const entries = timelineEntries([event(submitted), event(confirmed), blocked]);
    expect(entries.map(({ event: item }) => item.kind)).toEqual(['tx_confirmed', 'tx_blocked']);
  });

  it('keeps the receipt block when the on-chain revert reason arrives afterward', () => {
    const reverted = event({ ...confirmed, status: 'reverted' });
    const reason = event({
      ...base,
      id: '11',
      kind: 'tx_blocked',
      stage: 'onchain',
      target: address,
      action: '0x12345678',
      reason: 'OVER_TX_CAP',
      reasonSource: 'onchain_revert_data',
      hash,
    });
    expect(timelineEntries([reverted, reason])).toEqual([{ key: hash, event: reason, blockNumber: '12' }]);
  });

  it('keeps the transaction row when its HCS audit record shares the hash', () => {
    const receipt = event(confirmed);
    const published = event({ ...audit, id: '11', kind: 'audit_published', sequenceNumber: '1' });
    const failed = event({ ...audit, id: '12', kind: 'audit_failed', attempts: 3, error: 'HCS unavailable' });
    expect(timelineEntries([receipt, published, failed])).toEqual([
      { key: hash, event: receipt, blockNumber: '12' },
      { key: '11', event: published, blockNumber: undefined },
      { key: '12', event: failed, blockNumber: undefined },
    ]);
  });

  it('refreshes mandate balances only after a receipt or a finished run', () => {
    expect(changesMandateState(event(confirmed))).toBe(true);
    expect(changesMandateState(event({ ...base, id: '11', kind: 'run_completed', summary: 'Done.' }))).toBe(true);
    expect(changesMandateState(event(submitted))).toBe(false);
  });

  it('advances a run completed during the initial history fetch', () => {
    const complete = event({ ...base, id: '11', kind: 'run_completed', summary: 'Transfer finished.' });
    expect(runHistory([], [event(start), complete])[0]).toMatchObject({
      status: 'completed',
      summary: 'Transfer finished.',
    });
  });

  it('copies the run source from a live run_started event', () => {
    expect(runHistory([], [event({ ...start, source: 'interval' })])[0]).toMatchObject({ source: 'interval' });
    expect(runHistory([], [event(start)])[0]?.source).toBeUndefined();
  });

  it('preserves the authoritative failure state after a service restart', () => {
    const failed = { id: base.runId, goal: start.goal, startedAt: stamp, status: 'failed' } as const;
    expect(runHistory([failed], [event(start)])[0]).toEqual(failed);
  });
});
