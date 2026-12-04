import { describe, expect, it, vi } from 'vitest';
import { RunBusyError, RunManager, RunPendingTransactionError } from '../src/agent/runs.ts';
import { startIntervalTrigger } from '../src/agent/intervalTrigger.ts';
import { EventBus } from '../src/events/bus.ts';
import { MemoryEventStore } from '../src/events/store.ts';
import { createLogger } from '../src/logger.ts';

const agent = '0x00000000000000000000000000000000000000a1';
const principal = '0x00000000000000000000000000000000000000b2';
const chainId = 31337;
const hash = `0x${'ab'.repeat(32)}` as const;

describe('run admission', () => {
  it('blocks direct starts after restart until the original transaction has a receipt', async () => {
    const store = new MemoryEventStore();
    const previous = new EventBus(store);
    previous.publish({ kind: 'tx_submitted', chainId, hash, target: principal, action: '0x01' });
    const bus = new EventBus(store);
    const run = vi.fn(async () => 'done');
    const reconcilePending = vi.fn(async () => {});
    const runs = new RunManager({
      runner: { run },
      bus,
      reconcilePending,
      logger: createLogger('silent'),
      identity: { agent, principal, chainId },
    });
    await expect(runs.start('Scheduled goal')).rejects.toBeInstanceOf(RunPendingTransactionError);
    expect(run).not.toHaveBeenCalled();

    reconcilePending.mockImplementationOnce(async () => {
      bus.publish({ kind: 'tx_confirmed', chainId, hash, blockNumber: '1', status: 'success' });
    });
    const admitted = await runs.start('Scheduled goal');
    await expect(runs.wait(admitted.id)).resolves.toMatchObject({ status: 'completed' });
    expect(reconcilePending).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('serializes competing starts while checking the receipt', async () => {
    const bus = new EventBus();
    bus.publish({ kind: 'tx_pending', chainId, hash, target: principal, action: '0x01' });
    let finishReconciliation!: () => void;
    const reconcilePending = () =>
      new Promise<void>((resolve) => {
        finishReconciliation = () => {
          bus.publish({ kind: 'tx_confirmed', chainId, hash, blockNumber: '1', status: 'reverted' });
          resolve();
        };
      });
    const run = vi.fn(async () => 'done');
    const runs = new RunManager({
      runner: { run },
      bus,
      reconcilePending,
      logger: createLogger('silent'),
      identity: { agent, principal, chainId },
    });

    const first = runs.start('Manual goal');
    await expect(runs.start('Scheduled goal')).rejects.toBeInstanceOf(RunBusyError);
    expect(run).not.toHaveBeenCalled();
    finishReconciliation();
    await first;
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('stops future interval ticks and cancels admission still waiting on a receipt during shutdown', async () => {
    vi.useFakeTimers();
    const bus = new EventBus();
    bus.publish({ kind: 'tx_pending', chainId, hash, target: principal, action: '0x01' });
    let finishReconciliation!: () => void;
    const reconcilePending = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishReconciliation = () => {
            bus.publish({ kind: 'tx_confirmed', chainId, hash, blockNumber: '1', status: 'success' });
            resolve();
          };
        }),
    );
    const run = vi.fn(async () => 'done');
    const logger = createLogger('silent');
    const runs = new RunManager({
      runner: { run },
      bus,
      reconcilePending,
      logger,
      identity: { agent, principal, chainId },
    });
    const trigger = startIntervalTrigger({ runs, goal: 'Scheduled goal', intervalMs: 1000, logger });

    try {
      await vi.advanceTimersByTimeAsync(1000);
      await expect(runs.start('Manual goal')).rejects.toBeInstanceOf(RunBusyError);
      await vi.advanceTimersByTimeAsync(3000);
      expect(reconcilePending).toHaveBeenCalledTimes(1);
      trigger.stop();
      finishReconciliation();
      await vi.advanceTimersByTimeAsync(5000);
      expect(reconcilePending).toHaveBeenCalledTimes(1);
      expect(run).not.toHaveBeenCalled();
      expect(runs.list()).toEqual([]);
    } finally {
      trigger.stop();
      vi.useRealTimers();
    }
  });
});

describe('run source', () => {
  it('records the origin of each run and restores it after a restart', async () => {
    const store = new MemoryEventStore();
    const bus = new EventBus(store);
    const deps = {
      runner: { run: vi.fn(async () => 'done') },
      reconcilePending: vi.fn(async () => {}),
      logger: createLogger('silent'),
      identity: { agent, principal, chainId } as const,
    };
    const runs = new RunManager({ ...deps, bus });

    const manual = await runs.start('Manual goal');
    await runs.wait(manual.id);
    const scheduled = await runs.start('Scheduled goal', undefined, 'interval');
    await runs.wait(scheduled.id);

    expect(manual.source).toBe('manual');
    expect(scheduled.source).toBe('interval');
    expect(bus.history().filter((event) => event.kind === 'run_started')).toMatchObject([
      { runId: manual.id, source: 'manual' },
      { runId: scheduled.id, source: 'interval' },
    ]);

    const restarted = new RunManager({ ...deps, bus: new EventBus(store) });
    expect(restarted.get(manual.id)?.source).toBe('manual');
    expect(restarted.get(scheduled.id)?.source).toBe('interval');
  });
});
