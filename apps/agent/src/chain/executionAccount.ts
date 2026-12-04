import { concat, isAddressEqual, keccak256, parseAbi, stringToHex, type Address } from 'viem';
import { agentExecutorAbi, agentMandateAbi, supportsEip7702 } from '@kai/shared';
import type { ChainContext } from './clients.ts';

export interface ExecutionDeployment {
  agentExecutor: Address;
  agentMandate: Address;
  standaloneExecutorFactory?: Address | undefined;
}

export interface ExecutionAccounts {
  principal: Address;
  executor?: Address | undefined;
}

export type ExecutionAccountCheck = (accounts: ExecutionAccounts) => Promise<void>;

// Read-only interfaces shared with the standalone contracts in the stacked contracts PR.
const standaloneReadAbi = parseAbi([
  'function executorOf(address principal) view returns (address)',
  'function principal() view returns (address)',
]);
const recorderRole = keccak256(stringToHex('RECORDER_ROLE'));

export function createExecutionAccountCheck(
  chain: ChainContext,
  deployment: ExecutionDeployment,
): ExecutionAccountCheck {
  const client = chain.publicClient;
  return async ({ principal, executor = principal }) => {
    if ((await client.getChainId()) !== chain.chainId) {
      throw new Error('CHAIN_ID_MISMATCH');
    }

    if (supportsEip7702(chain.chainId)) {
      const expectedCode = concat(['0xef0100', deployment.agentExecutor]).toLowerCase();
      const code = await client.getCode({ address: executor });
      if (!isAddressEqual(executor, principal) || code?.toLowerCase() !== expectedCode) {
        throw new Error('PRINCIPAL_DELEGATION_MISMATCH');
      }
    } else {
      const factory = deployment.standaloneExecutorFactory;
      if (!factory) {
        throw new Error('STANDALONE_FACTORY_REQUIRED');
      }
      const expectedExecutor = await client.readContract({
        address: factory,
        abi: standaloneReadAbi,
        functionName: 'executorOf',
        args: [principal],
      });
      if (!isAddressEqual(executor, expectedExecutor)) {
        throw new Error('STANDALONE_EXECUTOR_MISMATCH');
      }
      const code = await client.getCode({ address: executor });
      if (!code || code === '0x') {
        throw new Error('STANDALONE_EXECUTOR_NOT_DEPLOYED');
      }
      const [owner, canRecord] = await Promise.all([
        client.readContract({ address: executor, abi: standaloneReadAbi, functionName: 'principal' }),
        client.readContract({
          address: deployment.agentMandate,
          abi: agentMandateAbi,
          functionName: 'hasRole',
          args: [recorderRole, executor],
        }),
      ]);
      if (!isAddressEqual(owner, principal)) {
        throw new Error('STANDALONE_PRINCIPAL_MISMATCH');
      }
      if (!canRecord) {
        throw new Error('STANDALONE_RECORDER_ROLE_REQUIRED');
      }
    }

    const registry = await client.readContract({ address: executor, abi: agentExecutorAbi, functionName: 'rams' });
    if (!isAddressEqual(registry, deployment.agentMandate)) {
      throw new Error('EXECUTOR_REGISTRY_MISMATCH');
    }
  };
}
