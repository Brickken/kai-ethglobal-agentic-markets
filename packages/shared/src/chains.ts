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
 * Whether the chain supports EIP-7702 delegated EOAs as RAMS principals.
 * Hedera Testnet currently disables EIP-7702 / type-4 transactions and uses KaiVault instead.
 */
export function supportsEip7702(chainId: number): boolean {
  return chainId !== hederaTestnet.id;
}

/** Block explorer link for a transaction, or undefined for chains without an explorer (anvil). */
export function txExplorerUrl(chainId: number, hash: string): string | undefined {
  const explorer = isKaiChainId(chainId) ? kaiChains[chainId].blockExplorers?.default.url : undefined;
  return explorer ? `${explorer}/tx/${hash}` : undefined;
}
