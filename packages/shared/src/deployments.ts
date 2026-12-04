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
});

export type Deployment = z.infer<typeof deploymentSchema>;
