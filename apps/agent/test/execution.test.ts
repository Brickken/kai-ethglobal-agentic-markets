import { describe, expect, it, vi } from 'vitest';
import { ContractFunctionRevertedError, encodeErrorResult, getAddress, keccak256, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { agentMandateAbi, standaloneExecutorAbi } from '@kai/shared';
import type { PreparedCall } from '../src/actions/types.ts';
import { RunManager } from '../src/agent/runs.ts';
import type { ChainContext } from '../src/chain/clients.ts';
import { ExecutionService } from '../src/chain/execution.ts';
import type { MandateService } from '../src/chain/mandate.ts';
import { EventBus } from '../src/events/bus.ts';
import { MemoryEventStore } from '../src/events/store.ts';
import { createLogger } from '../src/logger.ts';

const AGENT = privateKeyToAccount('0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a');
const PRINCIPAL = getAddress('0x1111111111111111111111111111111111111111');
const EXECUTOR = getAddress('0x3333333333333333333333333333333333333333');
const TARGET = getAddress('0x2222222222222222222222222222222222222222');
const SIGNED: Hex = '0x1234';
const TX_HASH = keccak256(SIGNED);

const baseCall: PreparedCall = {
  target: TARGET,
  data: '0xa9059cbb000000000000000000000000000000000000000000000000000000000000dead0000000000000000000000000000000000000000000000000000000000000064',
  flows: [],
  description: 'transfer 100 to the treasury',
};

function makeHarness(options?: {
  simulateImpl?: (params: unknown) => Promise<unknown>;
  receiptStatus?: 'success' | 'reverted';
  enforcementDemo?: boolean;
  bus?: EventBus;
}) {
  const simulateContract = vi.fn(options?.simulateImpl ?? (async () => ({ result: '0x' })));
  const prepareTransactionRequest = vi.fn(async () => ({}));
  const signTransaction = vi.fn(async () => SIGNED);
  const sendRawTransaction = vi.fn(async () => TX_HASH);
  const getTransactionReceipt = vi.fn(async () => ({ status: 'success', blockNumber: 42n }));
  const waitForTransactionReceipt = vi.fn(async () => ({
    blockNumber: 42n,
    status: options?.receiptStatus ?? 'success',
  }));
  const canExecute = vi.fn(async () => ({ ok: true, reason: 'OK' as const }));
  const bus = options?.bus ?? new EventBus();
  const chain = {
    chainId: 296,
    agent: AGENT,
    publicClient: { simulateContract, waitForTransactionReceipt, getTransactionReceipt },
    walletClient: { prepareTransactionRequest, signTransaction, sendRawTransaction },
  } as unknown as ChainContext;
  const mandate = { canExecute } as unknown as MandateService;
  const service = new ExecutionService({
    chain,
    mandate,
    bus,
    logger: createLogger('silent'),
    enforcementDemo: options?.enforcementDemo ?? false,
  });
  return {
    service,
    bus,
    simulateContract,
    prepareTransactionRequest,
    sendRawTransaction,
    canExecute,
    waitForTransactionReceipt,
    getTransactionReceipt,
  };
}

describe('ExecutionService', () => {
  it("checks the principal's mandate and calls execute on the executor", async () => {
    const { service, simulateContract, prepareTransactionRequest, sendRawTransaction, canExecute } = makeHarness();
    const result = await service.execute(baseCall, { principal: PRINCIPAL, executor: EXECUTOR, runId: 'r1' });
    expect(result).toMatchObject({ status: 'executed', hash: TX_HASH, blockNumber: '42' });
    expect(canExecute).toHaveBeenCalledWith(expect.objectContaining({ principal: PRINCIPAL, target: TARGET }));
    expect(simulateContract).toHaveBeenCalledWith(
      expect.objectContaining({ address: EXECUTOR, functionName: 'execute', args: [TARGET, baseCall.data] }),
    );
    expect(prepareTransactionRequest).toHaveBeenCalledWith(
      expect.objectContaining({ to: EXECUTOR, data: expect.stringMatching(/^0x/) }),
    );
    expect(sendRawTransaction).toHaveBeenCalledWith({ serializedTransaction: SIGNED });
  });

  it('decodes a CannotExecute simulation revert as a blocked event', async () => {
    const raw = encodeErrorResult({
      abi: standaloneExecutorAbi,
      errorName: 'CannotExecute',
      args: [AGENT.address, TARGET, '0xa9059cbb', 8],
    });
    const { service, bus } = makeHarness({
      simulateImpl: async () => {
        throw new ContractFunctionRevertedError({ abi: standaloneExecutorAbi, data: raw, functionName: 'execute' });
      },
    });
    const result = await service.execute(baseCall, { principal: PRINCIPAL, executor: EXECUTOR, runId: 'r2' });
    expect(result).toEqual({ status: 'blocked', stage: 'simulation', reason: 'CONSTRAINT_FAILED', hash: undefined });
    expect(bus.history({ runId: 'r2' }).at(-1)).toMatchObject({
      kind: 'tx_blocked',
      stage: 'simulation',
      reason: 'CONSTRAINT_FAILED',
    });
  });

  it('replays execute on the parent block to explain on-chain reverts', async () => {
    const raw = encodeErrorResult({ abi: agentMandateAbi, errorName: 'MandateBlocked', args: [10] });
    const { service, simulateContract } = makeHarness({
      enforcementDemo: true,
      receiptStatus: 'reverted',
      simulateImpl: async () => {
        throw new ContractFunctionRevertedError({ abi: agentMandateAbi, data: raw, functionName: 'recordExecution' });
      },
    });
    const result = await service.execute(baseCall, { principal: PRINCIPAL, executor: EXECUTOR, runId: 'r3' });
    expect(result).toEqual({ status: 'blocked', stage: 'onchain', reason: 'OVER_TX_CAP', hash: TX_HASH });
    expect(simulateContract).toHaveBeenCalledWith(
      expect.objectContaining({ address: EXECUTOR, functionName: 'execute', blockNumber: 41n }),
    );
  });

  it('retains the hash when submitted logging fails and reconciles it after restart without a new send', async () => {
    const store = new MemoryEventStore();
    const append = store.append.bind(store);
    vi.spyOn(store, 'append').mockImplementation((event) => {
      if (event.kind === 'tx_submitted') throw new Error('disk write failed');
      append(event);
    });
    const first = makeHarness({ bus: new EventBus(store) });
    first.waitForTransactionReceipt.mockRejectedValueOnce(new Error('receipt timeout'));
    const context = { principal: PRINCIPAL, executor: EXECUTOR, runId: 'original' };
    await expect(first.service.execute(baseCall, context)).resolves.toEqual({ status: 'pending', hash: TX_HASH });
    expect(store.load().find((event) => event.kind === 'tx_pending')).toMatchObject({ hash: TX_HASH });

    const restarted = makeHarness({ bus: new EventBus(store) });
    restarted.getTransactionReceipt.mockRejectedValueOnce(new Error('receipt still pending'));
    await expect(restarted.service.execute(baseCall, { ...context, runId: 'waiting' })).resolves.toEqual({
      status: 'pending',
      hash: TX_HASH,
    });
    await expect(restarted.service.execute(baseCall, { ...context, runId: 'retry' })).resolves.toEqual({
      status: 'reconciled',
      hash: TX_HASH,
      receiptStatus: 'success',
    });
    expect(restarted.sendRawTransaction).not.toHaveBeenCalled();
    expect(restarted.bus.history({ runId: 'original' }).at(-1)).toMatchObject({ kind: 'tx_confirmed', hash: TX_HASH });
    expect(restarted.bus.pendingTransaction(296)).toBeUndefined();
  });

  it('reconciles an outstanding receipt at run admission without submitting another transaction', async () => {
    const { service, bus, sendRawTransaction, getTransactionReceipt } = makeHarness();
    bus.publish({ kind: 'tx_pending', chainId: 296, runId: 'original', hash: TX_HASH, target: TARGET, action: '0x01' });
    const run = vi.fn(async () => 'done');
    const runs = new RunManager({
      runner: { run },
      bus,
      reconcilePending: () => service.reconcilePending(),
      logger: createLogger('silent'),
      identity: { agent: AGENT.address, principal: PRINCIPAL, chainId: 296 },
    });

    const admitted = await runs.start('Run once');

    expect(getTransactionReceipt).toHaveBeenCalledWith({ hash: TX_HASH });
    expect(sendRawTransaction).not.toHaveBeenCalled();
    expect(
      bus
        .history()
        .map((event) => event.kind)
        .slice(0, 3),
    ).toEqual(['tx_pending', 'tx_confirmed', 'run_started']);
    await expect(runs.wait(admitted.id)).resolves.toMatchObject({ status: 'completed' });
  });

  it('refuses to broadcast if the pending hash cannot be persisted', async () => {
    const store = new MemoryEventStore();
    const append = store.append.bind(store);
    vi.spyOn(store, 'append').mockImplementation((event) => {
      if (event.kind === 'tx_pending') throw new Error('disk write failed');
      append(event);
    });
    const { service, sendRawTransaction } = makeHarness({ bus: new EventBus(store) });
    await expect(service.execute(baseCall, { principal: PRINCIPAL, executor: EXECUTOR })).resolves.toMatchObject({
      status: 'blocked',
      reason: 'TX_JOURNAL_UNAVAILABLE',
    });
    expect(sendRawTransaction).not.toHaveBeenCalled();
  });
});
