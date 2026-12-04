import { agentMandateAbi, type Deployment } from '@kai/shared';
import { describe, expect, it, vi } from 'vitest';
import { keccak256, stringToHex, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import type { ChainContext } from '../src/chain/clients.ts';
import { ExecutionService } from '../src/chain/execution.ts';
import { createExecutionAccountCheck, type ExecutionAccounts } from '../src/chain/executionAccount.ts';
import type { MandateService } from '../src/chain/mandate.ts';
import { EventBus } from '../src/events/bus.ts';
import { createLogger } from '../src/logger.ts';

const principal: Address = '0x0000000000000000000000000000000000000001';
const executor: Address = '0x0000000000000000000000000000000000000002';
const factory: Address = '0x0000000000000000000000000000000000000003';
const deployment = {
  agentExecutor: '0x0000000000000000000000000000000000000004',
  agentMandate: '0x0000000000000000000000000000000000000005',
  standaloneExecutorFactory: factory,
} satisfies Pick<Deployment, 'agentExecutor' | 'agentMandate'> & { standaloneExecutorFactory: Address };
const agent = privateKeyToAccount('0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a');

function mockChain(
  chainId: number,
  code: Hex,
  overrides: { registry?: Address; owner?: Address; canRecord?: boolean; rpcChainId?: number } = {},
) {
  const readContract = vi.fn(async ({ functionName }: { functionName: string }) => {
    switch (functionName) {
      case 'executorOf':
        return executor;
      case 'rams':
        return overrides.registry ?? deployment.agentMandate;
      case 'principal':
        return overrides.owner ?? principal;
      case 'hasRole':
        return overrides.canRecord ?? true;
      default:
        throw new Error(`Unexpected function ${functionName}`);
    }
  });
  const writeContract = vi.fn();
  const chain = {
    chainId,
    agent,
    publicClient: {
      getChainId: async () => overrides.rpcChainId ?? chainId,
      getCode: async () => code,
      readContract,
    },
    walletClient: { writeContract },
  } as unknown as ChainContext;
  return { chain, readContract, writeContract };
}

describe('execution account checks', () => {
  it('accepts delegation to the configured implementation and blocks an undelegated account', async () => {
    const delegated = mockChain(11155111, `0xef0100${deployment.agentExecutor.slice(2)}`);
    await expect(createExecutionAccountCheck(delegated.chain, deployment)({ principal })).resolves.toBeUndefined();

    const ordinary = mockChain(11155111, '0x');
    await expect(createExecutionAccountCheck(ordinary.chain, deployment)({ principal })).rejects.toThrow(
      'PRINCIPAL_DELEGATION_MISMATCH',
    );
  });

  it('accepts a deployed factory executor with the principal, registry and recorder role', async () => {
    const { chain, readContract } = mockChain(296, '0x6000');
    await expect(createExecutionAccountCheck(chain, deployment)({ principal, executor })).resolves.toBeUndefined();
    expect(readContract).toHaveBeenCalledWith(
      expect.objectContaining({ address: factory, functionName: 'executorOf', args: [principal] }),
    );
    expect(readContract).toHaveBeenCalledWith({
      address: deployment.agentMandate,
      abi: agentMandateAbi,
      functionName: 'hasRole',
      args: [keccak256(stringToHex('RECORDER_ROLE')), executor],
    });
  });

  it.each([
    [{ rpcChainId: 295 }, 'CHAIN_ID_MISMATCH'],
    [{ owner: factory }, 'STANDALONE_PRINCIPAL_MISMATCH'],
    [{ canRecord: false }, 'STANDALONE_RECORDER_ROLE_REQUIRED'],
    [{ registry: factory }, 'EXECUTOR_REGISTRY_MISMATCH'],
  ] as const)('rejects invalid standalone executor settings %o', async (overrides, reason) => {
    const { chain } = mockChain(296, '0x6000', overrides);
    await expect(createExecutionAccountCheck(chain, deployment)({ principal, executor })).rejects.toThrow(reason);
  });

  it('blocks a predicted but undeployed executor even in enforcement-demo mode', async () => {
    const { chain, writeContract } = mockChain(296, '0x');
    const service = new ExecutionService({
      chain: { ...chain, checkExecutionAccount: createExecutionAccountCheck(chain, deployment) },
      mandate: {} as MandateService,
      bus: new EventBus(),
      logger: createLogger('silent'),
      enforcementDemo: true,
    });
    const accounts: ExecutionAccounts & { executor: Address } = { principal, executor };
    await expect(
      service.execute({ target: factory, data: '0xa9059cbb', description: 'demo transfer', flows: [] }, accounts),
    ).resolves.toMatchObject({ status: 'blocked', stage: 'preflight', reason: 'STANDALONE_EXECUTOR_NOT_DEPLOYED' });
    expect(writeContract).not.toHaveBeenCalled();
  });
});
