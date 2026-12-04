import { describe, expect, it, vi } from 'vitest';
import { ContractFunctionRevertedError, encodeErrorResult, getAddress, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { agentMandateAbi, standaloneExecutorAbi } from '@kai/shared';
import type { PreparedCall } from '../src/actions/types.ts';
import type { ChainContext } from '../src/chain/clients.ts';
import { ExecutionService } from '../src/chain/execution.ts';
import type { MandateService } from '../src/chain/mandate.ts';
import { EventBus } from '../src/events/bus.ts';
import { createLogger } from '../src/logger.ts';

const AGENT = privateKeyToAccount('0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a');
const PRINCIPAL = getAddress('0x1111111111111111111111111111111111111111');
const EXECUTOR = getAddress('0x3333333333333333333333333333333333333333');
const TARGET = getAddress('0x2222222222222222222222222222222222222222');
const TX_HASH = `0x${'ab'.repeat(32)}` as Hex;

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
}) {
  const simulateContract = vi.fn(options?.simulateImpl ?? (async () => ({ result: '0x' })));
  const writeContract = vi.fn(async () => TX_HASH);
  const waitForTransactionReceipt = vi.fn(async () => ({
    blockNumber: 42n,
    status: options?.receiptStatus ?? 'success',
  }));
  const canExecute = vi.fn(async () => ({ ok: true, reason: 'OK' as const }));
  const bus = new EventBus();
  const chain = {
    chainId: 296,
    agent: AGENT,
    publicClient: { simulateContract, waitForTransactionReceipt },
    walletClient: { writeContract },
  } as unknown as ChainContext;
  const mandate = { canExecute } as unknown as MandateService;
  const service = new ExecutionService({
    chain,
    mandate,
    bus,
    logger: createLogger('silent'),
    enforcementDemo: options?.enforcementDemo ?? false,
  });
  return { service, bus, simulateContract, writeContract, canExecute };
}

describe('ExecutionService', () => {
  it("checks the principal's mandate and calls execute on the executor", async () => {
    const { service, simulateContract, writeContract, canExecute } = makeHarness();
    const result = await service.execute(baseCall, { principal: PRINCIPAL, executor: EXECUTOR, runId: 'r1' });
    expect(result).toMatchObject({ status: 'executed', hash: TX_HASH, blockNumber: '42' });
    expect(canExecute).toHaveBeenCalledWith(expect.objectContaining({ principal: PRINCIPAL, target: TARGET }));
    expect(simulateContract).toHaveBeenCalledWith(
      expect.objectContaining({ address: EXECUTOR, functionName: 'execute', args: [TARGET, baseCall.data] }),
    );
    expect(writeContract).toHaveBeenCalledWith(
      expect.objectContaining({ address: EXECUTOR, functionName: 'execute', args: [TARGET, baseCall.data] }),
    );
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
});
