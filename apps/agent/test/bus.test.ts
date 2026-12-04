import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EventBus } from '../src/events/bus.ts';
import { JsonlEventStore } from '../src/events/store.ts';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

describe('EventBus', () => {
  it('assigns monotonic ids, notifies subscribers and filters history', () => {
    const bus = new EventBus();
    const seen: string[] = [];
    const unsubscribe = bus.subscribe((event) => seen.push(event.id));
    bus.publish({ kind: 'thought', runId: 'a', text: 'one' });
    bus.publish({ kind: 'thought', runId: 'b', text: 'two' });
    unsubscribe();
    bus.publish({ kind: 'thought', runId: 'a', text: 'three' });
    expect(seen).toEqual(['1', '2']);
    expect(bus.history({ afterId: 1 }).map((event) => event.id)).toEqual(['2', '3']);
    expect(bus.history({ runId: 'a' }).map((event) => event.id)).toEqual(['1', '3']);
  });

  it('rejects events that break the schema', () => {
    const bus = new EventBus();
    expect(() => bus.publish({ kind: 'tx_submitted', hash: '0x12', target: '0x1', action: '0x' } as never)).toThrow();
  });

  it('reloads the audit log from disk and continues the id sequence', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kai-bus-'));
    dirs.push(dir);
    const path = join(dir, 'events.jsonl');
    const first = new EventBus(new JsonlEventStore(path));
    first.publish({ kind: 'thought', text: 'persisted' });
    const second = new EventBus(new JsonlEventStore(path));
    expect(second.history()).toHaveLength(1);
    expect(second.publish({ kind: 'thought', text: 'next' }).id).toBe('2');
  });

  it('ignores truncated or corrupted trailing lines in events.jsonl on startup', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kai-bus-'));
    dirs.push(dir);
    const path = join(dir, 'events.jsonl');
    const first = new EventBus(new JsonlEventStore(path));
    first.publish({ kind: 'thought', text: 'good-1' });
    appendFileSync(path, '{"id":"2","kind":"thought","text":"trun');
    const second = new EventBus(new JsonlEventStore(path));
    expect(second.history()).toHaveLength(1);
    expect(second.history()[0]?.id).toBe('1');
    expect(second.publish({ kind: 'thought', text: 'good-2' }).id).toBe('2');
  });

  it('restores a pending hash outside the dashboard buffer after a partial log write', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kai-bus-'));
    dirs.push(dir);
    const path = join(dir, 'events.jsonl');
    const hash = `0x${'ab'.repeat(32)}` as const;
    const target = '0x0000000000000000000000000000000000000001';
    const first = new EventBus(new JsonlEventStore(path));
    appendFileSync(path, '{"kind":"unterminated');
    first.publish({ kind: 'tx_pending', chainId: 296, hash, target, action: '0x01' });
    first.publish({ kind: 'thought', text: 'latest dashboard event' });

    const reopened = new EventBus(new JsonlEventStore(path), 1);
    expect(reopened.history()).toMatchObject([{ kind: 'thought' }]);
    expect(reopened.pendingTransaction(296)).toMatchObject({ hash, kind: 'tx_pending' });
    reopened.publish({ kind: 'tx_confirmed', chainId: 296, hash, blockNumber: '1', status: 'success' });
    expect(new EventBus(new JsonlEventStore(path)).pendingTransaction(296)).toBeUndefined();
  });

  it('guards history against non-positive or NaN limits and afterId values', () => {
    const bus = new EventBus();
    bus.publish({ kind: 'thought', text: 'one' });
    bus.publish({ kind: 'thought', text: 'two' });
    expect(bus.history({ limit: 0 })).toEqual([]);
    expect(bus.history({ limit: -3 })).toEqual([]);
    expect(bus.history({ limit: Number.NaN })).toEqual([]);
    expect(bus.history({ afterId: Number.NaN }).map((event) => event.id)).toEqual(['1', '2']);
    expect(bus.history({ afterId: -5 }).map((event) => event.id)).toEqual(['1', '2']);
  });
});
