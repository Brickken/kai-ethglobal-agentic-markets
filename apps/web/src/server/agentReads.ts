import 'server-only';

import { addressSchema, NO_MANDATE_EXPIRY } from '@kai/shared';
import { z } from 'zod';

const healthSchema = z.object({
  chainId: z.number().int().positive(),
  runsEnabled: z.boolean(),
  agent: addressSchema.optional(),
  principal: addressSchema.optional(),
  executor: addressSchema.optional(),
  registry: addressSchema.optional(),
  tokens: z.record(z.string(), addressSchema).default({}),
  skill: z.string().nullable().optional(),
  treasuryTransfer: z.object({ token: addressSchema, recipient: addressSchema }).optional(),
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

export type AgentHealth = z.infer<typeof healthSchema>;
export type AgentMandate = z.infer<typeof mandateSchema>;
export type AgentRead<T> = { ok: true; data: T } | { ok: false; status: number; message: string };

const agentConfig = z
  .object({
    KAI_AGENT_BASE_URL: z.url({ protocol: /^https?$/ }),
    KAI_RUN_API_TOKEN: z.string().min(1),
  })
  .safeParse(process.env);

async function readAgent<T>(
  pathname: '/health' | '/mandate',
  schema: z.ZodType<T>,
  target?: string,
): Promise<AgentRead<T>> {
  if (!agentConfig.success) {
    return { ok: false, status: 503, message: 'Configure the dashboard connection to the agent service.' };
  }

  const url = new URL(pathname, agentConfig.data.KAI_AGENT_BASE_URL);
  if (target) url.searchParams.set('target', target);

  try {
    const response = await fetch(url, {
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(8_000),
      headers: { Authorization: `Bearer ${agentConfig.data.KAI_RUN_API_TOKEN}`, Accept: 'application/json' },
    });

    if (!response.ok) {
      if (pathname === '/mandate' && response.status === 400) {
        return {
          ok: false,
          status: 400,
          message: 'The agent needs a target, principal and agent address to read the mandate.',
        };
      }
      return { ok: false, status: 502, message: 'The agent service could not complete this request.' };
    }

    const parsed = schema.safeParse(await response.json());
    if (!parsed.success) return { ok: false, status: 502, message: 'The agent returned an unexpected response.' };

    return { ok: true, data: parsed.data };
  } catch {
    return { ok: false, status: 502, message: 'The agent service is currently unreachable.' };
  }
}

export const readAgentHealth = () => readAgent('/health', healthSchema);
export const readAgentMandate = (target?: string) => readAgent('/mandate', mandateSchema, target);
