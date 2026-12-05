import 'server-only';

import { addressSchema, NO_MANDATE_EXPIRY } from '@kai/shared';
import { z } from 'zod';
import { intervalTriggerSchema } from '@/schedule/intervalSchedule';
import { type AgentRead, parseAgentJson, requestAgent } from './agentTransport';

const healthSchema = z.object({
  chainId: z.number().int().positive(),
  runsEnabled: z.boolean(),
  intervalTrigger: intervalTriggerSchema,
  agent: addressSchema.optional(),
  principal: addressSchema.optional(),
  executor: addressSchema.optional(),
  registry: addressSchema.optional(),
  tokens: z.record(z.string(), addressSchema).default({}),
  skill: z.string().nullable().optional(),
  treasuryTransfer: z.object({ token: addressSchema, recipient: addressSchema }).optional(),
  uniswapSwap: z
    .object({ router: addressSchema, tokenIn: addressSchema, tokenOut: addressSchema, fee: z.number().int() })
    .optional(),
  hcs: z
    .object({
      enabled: z.boolean(),
      topicId: z.string().optional(),
      topicExplorerUrl: z.url({ protocol: /^https?$/ }).optional(),
      pendingCount: z.number().optional(),
    })
    .optional(),
});

const chainTimestampSchema = z.number().int().min(0).max(NO_MANDATE_EXPIRY);

const mandateSchema = z.object({
  exists: z.boolean(),
  target: addressSchema,
  revoked: z.boolean(),
  agentFrozen: z.boolean(),
  principalFrozen: z.boolean(),
  chainTimestamp: chainTimestampSchema.optional(),
  validFrom: chainTimestampSchema.optional(),
  validUntil: chainTimestampSchema.optional(),
  executor: addressSchema.optional(),
  treasury: addressSchema.optional(),
  token: z
    .object({
      symbol: z.string(),
      decimals: z.number().int().nonnegative(),
      executorBalanceFormatted: z.string().optional(),
      treasuryBalanceFormatted: z.string().optional(),
    })
    .optional(),
  limits: z.array(
    z.object({
      asset: addressSchema,
      direction: z.string(),
      assetSymbol: z.string().optional(),
      maxTransactionValueFormatted: z.string().nullable().optional(),
      remainingCumulativeValueFormatted: z.string().nullable().optional(),
    }),
  ),
});

const mandateListSchema = z.object({ mandates: z.array(mandateSchema.extend({ label: z.string().max(80) })) });

export type AgentHealth = z.infer<typeof healthSchema>;
export type AgentMandateEntry = z.infer<typeof mandateListSchema>['mandates'][number];
export type AgentMandate = z.infer<typeof mandateSchema>;
async function readAgent<T>(
  pathname: '/health' | '/mandate' | '/mandates',
  schema: z.ZodType<T>,
  target?: string,
): Promise<AgentRead<T>> {
  const result = await requestAgent(pathname, { query: target ? new URLSearchParams({ target }) : undefined });
  if (!result.ok) return result;

  if (pathname === '/mandate' && result.data.status === 400) {
    return {
      ok: false,
      status: 400,
      message: 'The agent needs a target, principal and agent address to read the mandate.',
    };
  }
  if (!result.data.ok) {
    return { ok: false, status: 502, message: 'The agent service could not complete this request.' };
  }
  return parseAgentJson(result.data, schema);
}

export const readAgentHealth = () => readAgent('/health', healthSchema);
export const readAgentMandate = (target?: string) => readAgent('/mandate', mandateSchema, target);
export const readAgentMandates = () => readAgent('/mandates', mandateListSchema);
