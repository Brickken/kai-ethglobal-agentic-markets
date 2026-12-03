import { describe, expect, it, vi } from 'vitest';
import { ContractFunctionRevertedError, encodeErrorResult, getAddress, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { kaiVaultAbi } from '@kai/shared';
import type { PreparedCall } from '../src/actions/types.ts';
import type { ChainContext } from '../src/chain/clients.ts';
import { ExecutionService } from '../src/chain/execution.ts';
import type { MandateService } from '../src/chain/mandate.ts';
import { EventBus } from '../src/events/bus.ts';
import { createLogger } from '../src/logger.ts';

const AGENT = privateKeyToAccount('0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a');
const VAULT = getAddress('0x1111111111111111111111111111111111111111');
const TARGET = getAddress('0x2222222222222222222222222222222222222222');
const TX_HASH = `0x${'ab'.repeat(32)}` as Hex;

const baseCall: PreparedCall = {
  target: TARGET,
  data: '0x219f5d17000000000000000000000000000000000000000000000000000000000000015a',
  flows: [],
  description: 'increaseLiquidity on SaucerSwap V2',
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
  return { service, bus, simulateContract, writeContract, waitForTransactionReceipt, canExecute };
}

describe('ExecutionService', () => {
  it('calls execute for zero-value calls', async () => {
    const { service, simulateContract, writeContract } = makeHarness();
    const result = await service.execute(baseCall, { principal: VAULT, runId: 'r1' });
    expect(result).toMatchObject({ status: 'executed', hash: TX_HASH, blockNumber: '42' });
    expect(simulateContract).toHaveBeenCalledWith(
      expect.objectContaining({ address: VAULT, functionName: 'execute', args: [TARGET, baseCall.data] }),
    );
    expect(writeContract).toHaveBeenCalledWith(
      expect.objectContaining({ address: VAULT, functionName: 'execute', args: [TARGET, baseCall.data] }),
    );
  });

  it('routes non-zero native value calls through KaiVault.executePayable', async () => {
    const { service, simulateContract, writeContract } = makeHarness();
    const payableCall: PreparedCall = { ...baseCall, value: 100_000_000n };
    const result = await service.execute(payableCall, { principal: VAULT, runId: 'r2' });
    expect(result).toMatchObject({ status: 'executed', hash: TX_HASH });
    expect(simulateContract).toHaveBeenCalledWith(
      expect.objectContaining({
        address: VAULT,
        functionName: 'executePayable',
        args: [TARGET, baseCall.data, 100_000_000n],
      }),
    );
    expect(writeContract).toHaveBeenCalledWith(
      expect.objectContaining({
        address: VAULT,
        functionName: 'executePayable',
        args: [TARGET, baseCall.data, 100_000_000n],
      }),
    );
  });

  it('decodes FeeOverCap simulation reverts as blocked events', async () => {
    const raw = encodeErrorResult({ abi: kaiVaultAbi, errorName: 'FeeOverCap', args: [200n, 100n] });
    const { service, bus } = makeHarness({
      simulateImpl: async () => {
        throw new ContractFunctionRevertedError({ abi: kaiVaultAbi, data: raw, functionName: 'executePayable' });
      },
    });
    const result = await service.execute({ ...baseCall, value: 200n }, { principal: VAULT, runId: 'r3' });
    expect(result).toEqual({ status: 'blocked', stage: 'simulation', reason: 'FEE_OVER_CAP', hash: undefined });
    expect(bus.history({ runId: 'r3' }).at(-1)).toMatchObject({
      kind: 'tx_blocked',
      stage: 'simulation',
      reason: 'FEE_OVER_CAP',
    });
  });

  it('replays executePayable on the parent block to explain on-chain reverts', async () => {
    const raw = encodeErrorResult({ abi: kaiVaultAbi, errorName: 'FeeOverBudget', args: [300n, 250n] });
    const { service, simulateContract } = makeHarness({
      enforcementDemo: true,
      receiptStatus: 'reverted',
      simulateImpl: async () => {
        throw new ContractFunctionRevertedError({ abi: kaiVaultAbi, data: raw, functionName: 'executePayable' });
      },
    });
    const result = await service.execute({ ...baseCall, value: 300n }, { principal: VAULT, runId: 'r4' });
    expect(result).toEqual({ status: 'blocked', stage: 'onchain', reason: 'FEE_OVER_BUDGET', hash: TX_HASH });
    expect(simulateContract).toHaveBeenCalledWith(
      expect.objectContaining({
        address: VAULT,
        functionName: 'executePayable',
        args: [TARGET, baseCall.data, 300n],
        blockNumber: 41n,
      }),
    );
  });
});
