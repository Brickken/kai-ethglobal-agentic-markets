import {
  createPublicClient,
  createWalletClient,
  http,
  type Chain,
  type Hex,
  type PrivateKeyAccount,
  type PublicClient,
  type Transport,
  type WalletClient,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { getKaiChain } from '@kai/shared';
import {
  createExecutionAccountCheck,
  type ExecutionAccountCheck,
  type ExecutionDeployment,
} from './executionAccount.ts';

export type KaiPublicClient = PublicClient<Transport, Chain>;
export type KaiWalletClient = WalletClient<Transport, Chain, PrivateKeyAccount>;

export interface ChainContext {
  chainId: number;
  chain: Chain;
  publicClient: KaiPublicClient;
  /** The agent's signing account. Undefined when AGENT_PRIVATE_KEY is not set (read-only mode). */
  agent: PrivateKeyAccount | undefined;
  walletClient: KaiWalletClient | undefined;
  checkExecutionAccount?: ExecutionAccountCheck;
}

export function createChainContext(options: {
  chainId: number;
  rpcUrl?: string | undefined;
  agentPrivateKey?: Hex | undefined;
  executionDeployment?: ExecutionDeployment | undefined;
}): ChainContext {
  const chain = getKaiChain(options.chainId);
  const transport = http(options.rpcUrl ?? chain.rpcUrls.default.http[0]);
  const publicClient = createPublicClient({ chain, transport });
  const agent = options.agentPrivateKey ? privateKeyToAccount(options.agentPrivateKey) : undefined;
  const walletClient = agent ? createWalletClient({ chain, transport, account: agent }) : undefined;
  const context: ChainContext = { chainId: options.chainId, chain, publicClient, agent, walletClient };
  if (options.executionDeployment) {
    context.checkExecutionAccount = createExecutionAccountCheck(context, options.executionDeployment);
  }
  return context;
}
