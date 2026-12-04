import { foundry, hederaTestnet, sepolia, type Chain } from 'viem/chains';

/** Chains Kai runs on. Foundry (anvil) is for local development only. */
export const kaiChains = {
  [sepolia.id]: sepolia,
  [hederaTestnet.id]: hederaTestnet,
  [foundry.id]: foundry,
} as const satisfies Record<number, Chain>;

export type KaiChainId = keyof typeof kaiChains;

export const supportedChainIds = Object.keys(kaiChains).map(Number) as KaiChainId[];

export function isKaiChainId(chainId: number): chainId is KaiChainId {
  return chainId in kaiChains;
}

export function getKaiChain(chainId: number): Chain {
  if (!isKaiChainId(chainId)) {
    throw new Error(`Unsupported chain ${chainId}. Supported: ${supportedChainIds.join(', ')}`);
  }
  return kaiChains[chainId];
}

/**
 * Whether each chain accepts EIP-7702 delegations. With it, the principal's EOA delegates to the AgentExecutor. Without
 * it, the StandaloneExecutorFactory creates the principal's StandaloneExecutor. Hedera Testnet rejects type-4
 * transactions until HIP-1340 is enabled.
 */
export const eip7702Support: Record<KaiChainId, boolean> = {
  [sepolia.id]: true,
  [hederaTestnet.id]: false,
  [foundry.id]: true,
};

export function supportsEip7702(chainId: number): boolean {
  return isKaiChainId(chainId) && eip7702Support[chainId];
}

/** Block explorer link for a transaction, or undefined for chains without an explorer (anvil). */
export function txExplorerUrl(chainId: number, hash: string): string | undefined {
  const explorer = isKaiChainId(chainId) ? kaiChains[chainId].blockExplorers?.default.url : undefined;
  if (!explorer) {
    return undefined;
  }
  const segment = chainId === hederaTestnet.id ? 'transaction' : 'tx';
  return `${explorer}/${segment}/${hash}`;
}

/** Public Hedera Mirror Node REST base URL for Hedera chains, or undefined for non-Hedera chains. */
export function hederaMirrorNodeUrl(chainId: number): string | undefined {
  if (chainId === hederaTestnet.id) {
    return 'https://testnet.mirrornode.hedera.com';
  }
  return undefined;
}

/** Public HashScan link for an HCS topic, or undefined on non-Hedera chains. */
export function hcsTopicExplorerUrl(chainId: number, topicId: string): string | undefined {
  if (chainId !== hederaTestnet.id) {
    return undefined;
  }
  return `${kaiChains[hederaTestnet.id].blockExplorers.default.url}/topic/${topicId}`;
}

/** Public Mirror Node REST link for a specific HCS topic message by sequence number. */
export function hcsMessageMirrorUrl(
  chainId: number,
  topicId: string,
  sequenceNumber: string | number,
): string | undefined {
  const base = hederaMirrorNodeUrl(chainId);
  return base ? `${base}/api/v1/topics/${topicId}/messages/${sequenceNumber}` : undefined;
}
