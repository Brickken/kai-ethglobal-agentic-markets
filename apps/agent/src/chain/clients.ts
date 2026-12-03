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

export type KaiPublicClient = PublicClient<Transport, Chain>;
export type KaiWalletClient = WalletClient<Transport, Chain, PrivateKeyAccount>;

export interface ChainContext {
  chainId: number;
  chain: Chain;
  publicClient: KaiPublicClient;
  /** The agent's signing account. Undefined when AGENT_PRIVATE_KEY is not set (read-only mode). */
  agent: PrivateKeyAccount | undefined;
  walletClient: KaiWalletClient | undefined;
}

export function createChainContext(options: {
  chainId: number;
  rpcUrl?: string | undefined;
  agentPrivateKey?: Hex | undefined;
}): ChainContext {
  const chain = getKaiChain(options.chainId);
  const transport = http(options.rpcUrl ?? chain.rpcUrls.default.http[0]);
  const publicClient = createPublicClient({ chain, transport });
  const agent = options.agentPrivateKey ? privateKeyToAccount(options.agentPrivateKey) : undefined;
  const walletClient = agent ? createWalletClient({ chain, transport, account: agent }) : undefined;
  return { chainId: options.chainId, chain, publicClient, agent, walletClient };
}
