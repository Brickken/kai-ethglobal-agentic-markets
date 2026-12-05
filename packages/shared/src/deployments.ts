import { z } from 'zod';
import { addressSchema } from './primitives';

/** Shape of contracts/deployments/<chainId>.json, written by contracts/script/Deploy.s.sol. */
export const deploymentSchema = z.object({
  chainId: z.number().int(),
  deployer: addressSchema,
  complianceProvider: addressSchema,
  agentMandate: addressSchema,
  agentExecutor: addressSchema,
  /** Deploys one StandaloneExecutor per principal, for chains without EIP-7702 such as Hedera Testnet. */
  standaloneExecutorFactory: addressSchema,
  deployedAtBlock: z.number().int(),
  /** Known tokens by symbol. The deploy script deploys no token, so they are added to the file by hand. */
  tokens: z.record(z.string(), addressSchema).default({}),
  /** Present when the chain is a local fork: the source chain and the pinned block it was forked at. */
  fork: z.object({ sourceChainId: z.number().int(), blockNumber: z.number().int().nonnegative() }).optional(),
  /** Uniswap v3 contracts on this chain, verified on-chain by whoever wrote them. Pools are keyed `T0/T1-fee`. */
  uniswapV3: z
    .object({
      factory: addressSchema,
      swapRouter02: addressSchema,
      quoterV2: addressSchema,
      pools: z.record(z.string(), addressSchema).default({}),
    })
    .optional(),
  /** Chainlink price feeds by pair, e.g. `ETH/USD`. */
  priceFeeds: z.record(z.string(), addressSchema).optional(),
});

export type Deployment = z.infer<typeof deploymentSchema>;
