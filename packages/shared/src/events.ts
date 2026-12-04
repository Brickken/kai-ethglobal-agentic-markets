import { z } from 'zod';
import { mandateReasons } from './mandate';
import { addressSchema, hexSchema, txHashSchema } from './primitives';

/**
 * Events the agent backend streams to the dashboard (GET /events, Server-Sent Events) and appends to its audit log.
 * This is the contract between the backend and the frontend: change it in one place, here.
 */
const base = {
  /** Monotonic id, also the SSE event id (use it as Last-Event-ID to resume). */
  id: z.string(),
  /** ISO-8601 timestamp. */
  ts: z.string(),
  runId: z.string().optional(),
  chainId: z.number().int().optional(),
};

const mandateReasonSchema = z.enum(mandateReasons);

export const kaiEventSchema = z.discriminatedUnion('kind', [
  z.object({
    ...base,
    kind: z.literal('run_started'),
    goal: z.string(),
    agent: addressSchema,
    principal: addressSchema,
  }),
  z.object({
    ...base,
    kind: z.literal('thought'),
    text: z.string(),
  }),
  z.object({
    ...base,
    kind: z.literal('tool_called'),
    tool: z.string(),
    input: z.unknown(),
  }),
  z.object({
    ...base,
    kind: z.literal('mandate_checked'),
    target: addressSchema,
    action: hexSchema,
    ok: z.boolean(),
    reason: mandateReasonSchema,
  }),
  z.object({
    ...base,
    kind: z.literal('tx_pending'),
    hash: txHashSchema,
    target: addressSchema,
    action: hexSchema,
    explorerUrl: z.string().optional(),
  }),
  z.object({
    ...base,
    kind: z.literal('tx_submitted'),
    hash: txHashSchema,
    target: addressSchema,
    action: hexSchema,
    explorerUrl: z.string().optional(),
  }),
  z.object({
    ...base,
    kind: z.literal('tx_confirmed'),
    hash: txHashSchema,
    blockNumber: z.string(),
    status: z.enum(['success', 'reverted']),
    explorerUrl: z.string().optional(),
  }),
  z.object({
    ...base,
    kind: z.literal('tx_blocked'),
    /** preflight: canExecute said no. simulation: the call reverted in eth_call. onchain: a mined tx reverted. */
    stage: z.enum(['preflight', 'simulation', 'onchain']),
    target: addressSchema,
    action: hexSchema,
    reason: z.string(),
    hash: txHashSchema.optional(),
  }),
  z.object({
    ...base,
    kind: z.literal('run_completed'),
    summary: z.string(),
  }),
  z.object({
    ...base,
    kind: z.literal('run_failed'),
    error: z.string(),
  }),
]);

export type KaiEvent = z.infer<typeof kaiEventSchema>;
export type KaiEventKind = KaiEvent['kind'];

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** An event before the bus assigns its id and timestamp. */
export type KaiEventInput = DistributiveOmit<KaiEvent, 'id' | 'ts'>;
