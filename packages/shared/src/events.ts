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

/**
 * Provenance of a block or revert reason so operators and judges can distinguish authoritative on-chain revert bytes
 * from parent-block replays or generic failed receipts.
 */
export const revertReasonSources = [
  'preflight',
  'simulation',
  'onchain_revert_data',
  'parent_block_replay',
  'receipt_status',
] as const;

export type RevertReasonSource = (typeof revertReasonSources)[number];

export const auditOutcomes = ['executed', 'reverted', 'blocked'] as const;
export type AuditOutcome = (typeof auditOutcomes)[number];

/** What started a run: an operator request (`POST /runs`) or the interval trigger. */
export const runSources = ['manual', 'interval'] as const;
export type RunSource = (typeof runSources)[number];

const revertReasonSourceSchema = z.enum(revertReasonSources);
const auditOutcomeSchema = z.enum(auditOutcomes);

const transferContextFields = {
  token: addressSchema.optional(),
  tokenSymbol: z.string().optional(),
  tokenDecimals: z.number().int().nonnegative().optional(),
  recipient: addressSchema.optional(),
  amount: z.string().optional(),
  amountFormatted: z.string().optional(),
  perTransactionCap: z.string().nullable().optional(),
  perTransactionCapFormatted: z.string().nullable().optional(),
};

const treasuryBalanceFields = {
  treasuryBalance: z.string().optional(),
  treasuryBalanceFormatted: z.string().optional(),
};

export const kaiEventSchema = z.discriminatedUnion('kind', [
  z.object({
    ...base,
    kind: z.literal('run_started'),
    goal: z.string(),
    agent: addressSchema,
    principal: addressSchema,
    /** Optional so audit logs written before this field still parse. */
    source: z.enum(runSources).optional(),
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
    executor: addressSchema.optional(),
    explorerUrl: z.string().optional(),
    ...transferContextFields,
  }),
  z.object({
    ...base,
    kind: z.literal('tx_submitted'),
    hash: txHashSchema,
    target: addressSchema,
    action: hexSchema,
    executor: addressSchema.optional(),
    explorerUrl: z.string().optional(),
    ...transferContextFields,
  }),
  z.object({
    ...base,
    kind: z.literal('tx_confirmed'),
    hash: txHashSchema,
    blockNumber: z.string(),
    status: z.enum(['success', 'reverted']),
    target: addressSchema.optional(),
    action: hexSchema.optional(),
    explorerUrl: z.string().optional(),
    ...transferContextFields,
    ...treasuryBalanceFields,
  }),
  z.object({
    ...base,
    kind: z.literal('tx_blocked'),
    /** preflight: canExecute said no. simulation: the call reverted in eth_call. onchain: a mined tx reverted. */
    stage: z.enum(['preflight', 'simulation', 'onchain']),
    target: addressSchema,
    action: hexSchema,
    reason: z.string(),
    reasonSource: revertReasonSourceSchema.optional(),
    rawRevertData: hexSchema.optional(),
    hash: txHashSchema.optional(),
    explorerUrl: z.string().optional(),
    ...transferContextFields,
    ...treasuryBalanceFields,
  }),
  z.object({
    ...base,
    kind: z.literal('audit_published'),
    auditKey: z.string(),
    sourceEventId: z.string(),
    outcome: auditOutcomeSchema,
    hash: txHashSchema.optional(),
    reason: z.string().optional(),
    reasonSource: revertReasonSourceSchema.optional(),
    topicId: z.string(),
    sequenceNumber: z.string(),
    hcsTransactionId: z.string().optional(),
    consensusTimestamp: z.string().optional(),
    topicExplorerUrl: z.string().optional(),
    messageMirrorUrl: z.string().optional(),
  }),
  z.object({
    ...base,
    kind: z.literal('audit_failed'),
    auditKey: z.string(),
    sourceEventId: z.string(),
    outcome: auditOutcomeSchema,
    hash: txHashSchema.optional(),
    topicId: z.string(),
    attempts: z.number().int().positive(),
    error: z.string(),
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
