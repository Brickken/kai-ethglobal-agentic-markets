import { describe, expect, it, vi } from 'vitest';
import { RunBusyError, RunManager, RunPendingTransactionError } from '../src/agent/runs.ts';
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
});
