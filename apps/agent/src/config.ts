import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { getAddress, zeroAddress, type Hex } from 'viem';
import { addressSchema } from '@kai/shared';
import type { TreasuryTransferConfig } from './agent/skills/treasuryTransfer.ts';

/** apps/agent */
export const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** Repository root. */
export const repoRoot = resolve(appRoot, '..', '..');

const booleanFromEnv = z.enum(['true', 'false', '1', '0']).transform((value) => value === 'true' || value === '1');

const privateKeySchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/, 'Expected a 32-byte hex private key')
  .transform((value) => value as Hex);

const originSchema = z
  .url({ protocol: /^https?$/ })
  .refine(
    (value) => URL.canParse(value) && new URL(value).origin === value,
    'Expected a single HTTP(S) origin with no trailing slash',
  );

const hederaEntityIdSchema = z.string().regex(/^\d+\.\d+\.\d+$/, 'Expected a Hedera entity ID such as 0.0.123456');

const envSchema = z.object({
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().positive().default(8787),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  CORS_ORIGIN: originSchema.default('http://localhost:3000'),
  KAI_TRIGGER_INTERVAL_MS: z.coerce.number().int().positive().max(2_147_483_647).optional(),
  KAI_TRIGGER_GOAL: z.string().trim().min(1).max(4000).optional(),
  KAI_RUN_API_TOKEN: z
    .string()
    .min(32)
    .regex(/^[A-Za-z0-9._~-]+$/)
    .optional(),
  KAI_CHAIN_ID: z.coerce.number().int().default(11155111),
  KAI_RPC_URL: z.url().optional(),
  HEDERA_MIRROR_NODE_URL: z.url({ protocol: /^https?$/ }).optional(),
  KAI_HCS_TOPIC_ID: hederaEntityIdSchema.optional(),
  HEDERA_OPERATOR_ID: hederaEntityIdSchema.optional(),
  HEDERA_OPERATOR_KEY: z.string().trim().min(1).optional(),
  SIM_ETHEREUM_RPC_URL: z.url({ protocol: /^https?$/ }).optional(),
  KAI_DEPLOYMENTS_DIR: z.string().default(resolve(repoRoot, 'contracts', 'deployments')),
  KAI_EVENTS_FILE: z.string().default(resolve(appRoot, 'data', 'events.jsonl')),
  AGENT_PRIVATE_KEY: privateKeySchema.optional(),
  PRINCIPAL_ADDRESS: addressSchema.optional(),
  KAI_SKILL: z.enum(['treasury-transfer', 'uniswap-swap']).optional(),
  KAI_DEMO_TOKEN: addressSchema.optional(),
  TREASURY_ADDRESS: addressSchema.optional(),
  KAI_MODEL: z.string().default('claude-haiku-5-5'),
  KAI_EFFORT: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).default('medium'),
  KAI_MAX_ITERATIONS: z.coerce.number().int().positive().default(12),
  KAI_ENFORCEMENT_DEMO: booleanFromEnv.default(false),
  KAI_BOOTSTRAP_RATE_LIMIT_DEMO: booleanFromEnv.default(false),
  UNISWAP_V3_SWAP_ROUTER: addressSchema.optional(),
  KAI_SWAP_TOKEN_IN: addressSchema.optional(),
  KAI_SWAP_TOKEN_OUT: addressSchema.optional(),
  KAI_SWAP_FEE: z.coerce
    .number()
    .pipe(z.union([z.literal(100), z.literal(500), z.literal(3000), z.literal(10000)]))
    .default(500),
  KAI_SWAP_SLIPPAGE_BPS: z.coerce.number().int().min(1).max(1000).default(50),
});

export interface HcsConfig {
  topicId: string;
  operatorId: string;
  operatorKey: string;
}

export interface KaiConfig {
  host: string;
  port: number;
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace';
  corsOrigin: string;
  runApiToken: string | undefined;
  trigger: { intervalMs: number; goal: string } | undefined;
  chainId: number;
  rpcUrl: string | undefined;
  hederaMirrorNodeUrl: string | undefined;
  hcs?: HcsConfig | undefined;
  simulationEthereumRpcUrl: string | undefined;
  deploymentsDir: string;
  eventsFile: string;
  agentPrivateKey: Hex | undefined;
  principalAddress: Hex | undefined;
  skill?: 'treasury-transfer' | 'uniswap-swap' | undefined;
  treasuryTransfer?: TreasuryTransferConfig;
  /** Uniswap swap skill settings. Tokens default to the deployment's USDC and WETH; router and quoter come from it. */
  swap?: { tokenIn?: Hex | undefined; tokenOut?: Hex | undefined; fee: 100 | 500 | 3000 | 10000; slippageBps: number };
  model: string;
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  maxIterations: number;
  /** Keep coverage checks and skip registry preflight and simulation for the on-chain enforcement demo. */
  enforcementDemo: boolean;
  bootstrapRateLimitDemo: boolean;
  uniswapV3SwapRouter: Hex | undefined;
}

/** Parses the configuration from environment variables. Empty values count as unset. */
export function parseConfig(env: Record<string, string | undefined>): KaiConfig {
  const present = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined && value !== ''));
  const parsed = envSchema.safeParse(present);
  if (!parsed.success) {
    throw new Error(`Invalid configuration:\n${z.prettifyError(parsed.error)}`);
  }
  const e = parsed.data;
  const intervalMs = e.KAI_TRIGGER_INTERVAL_MS;
  const goal = e.KAI_TRIGGER_GOAL;
  if ((intervalMs === undefined) !== (goal === undefined)) {
    throw new Error('Set KAI_TRIGGER_INTERVAL_MS and KAI_TRIGGER_GOAL together.');
  }
  if (e.KAI_HCS_TOPIC_ID && (!e.HEDERA_OPERATOR_ID || !e.HEDERA_OPERATOR_KEY)) {
    throw new Error('KAI_HCS_TOPIC_ID requires HEDERA_OPERATOR_ID and HEDERA_OPERATOR_KEY.');
  }
  const token = e.KAI_DEMO_TOKEN;
  const recipient = e.TREASURY_ADDRESS;
  const treasurySkill = e.KAI_SKILL === 'treasury-transfer';
  if (treasurySkill && (!token || token === zeroAddress || !recipient || recipient === zeroAddress)) {
    throw new Error('Treasury Transfer requires a nonzero KAI_DEMO_TOKEN and TREASURY_ADDRESS.');
  }
  return {
    host: e.HOST,
    port: e.PORT,
    logLevel: e.LOG_LEVEL,
    corsOrigin: e.CORS_ORIGIN,
    runApiToken: e.KAI_RUN_API_TOKEN,
    trigger: intervalMs !== undefined && goal !== undefined ? { intervalMs, goal } : undefined,
    chainId: e.KAI_CHAIN_ID,
    rpcUrl: e.KAI_RPC_URL,
    hederaMirrorNodeUrl: e.HEDERA_MIRROR_NODE_URL,
    ...(e.KAI_HCS_TOPIC_ID && e.HEDERA_OPERATOR_ID && e.HEDERA_OPERATOR_KEY
      ? {
          hcs: {
            topicId: e.KAI_HCS_TOPIC_ID,
            operatorId: e.HEDERA_OPERATOR_ID,
            operatorKey: e.HEDERA_OPERATOR_KEY,
          },
        }
      : {}),
    simulationEthereumRpcUrl: e.SIM_ETHEREUM_RPC_URL,
    deploymentsDir: e.KAI_DEPLOYMENTS_DIR,
    eventsFile: e.KAI_EVENTS_FILE,
    agentPrivateKey: e.AGENT_PRIVATE_KEY,
    principalAddress: e.PRINCIPAL_ADDRESS,
    ...(e.KAI_SKILL ? { skill: e.KAI_SKILL } : {}),
    ...(treasurySkill && token && recipient
      ? { treasuryTransfer: { token: getAddress(token.toLowerCase()), recipient: getAddress(recipient.toLowerCase()) } }
      : {}),
    model: e.KAI_MODEL,
    effort: e.KAI_EFFORT,
    maxIterations: e.KAI_MAX_ITERATIONS,
    enforcementDemo: e.KAI_ENFORCEMENT_DEMO,
    bootstrapRateLimitDemo: e.KAI_BOOTSTRAP_RATE_LIMIT_DEMO,
    ...(e.KAI_SKILL === 'uniswap-swap'
      ? {
          swap: {
            tokenIn: e.KAI_SWAP_TOKEN_IN,
            tokenOut: e.KAI_SWAP_TOKEN_OUT,
            fee: e.KAI_SWAP_FEE,
            slippageBps: e.KAI_SWAP_SLIPPAGE_BPS,
          },
        }
      : {}),
    uniswapV3SwapRouter: e.UNISWAP_V3_SWAP_ROUTER,
  };
}

/** Env file of the agent: KAI_ENV_FILE (relative to apps/agent, e.g. .env.fork or .env.hedera), else apps/agent/.env. */
export function envFilePath(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(appRoot, env.KAI_ENV_FILE?.trim() || '.env');
}

/** Loads the agent env file (if present) into process.env, then parses it. */
export function loadConfig(): KaiConfig {
  const envFile = envFilePath();
  if (existsSync(envFile)) {
    process.loadEnvFile(envFile);
  }
  return parseConfig(process.env);
}
