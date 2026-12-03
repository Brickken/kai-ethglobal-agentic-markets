import { z } from 'zod';
import { addressSchema } from './primitives';

/** Shape of contracts/deployments/<chainId>.json, written by contracts/script/Deploy.s.sol. */
export const deploymentSchema = z.object({
  chainId: z.number().int(),
  deployer: addressSchema,
  enforcer: addressSchema,
  complianceProvider: addressSchema,
  agentMandate: addressSchema,
  agentExecutor: addressSchema,
  deployedAtBlock: z.number().int(),
  tokens: z.record(z.string(), addressSchema),
});

export type Deployment = z.infer<typeof deploymentSchema>;
