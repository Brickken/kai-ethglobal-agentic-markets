import { txHashSchema } from '@kai/shared';
import { z } from 'zod';
import { runIdSchema, type RunEvent } from '@/runs/contracts';

const https = z.url({ protocol: /^https$/ });
const outcomeSchema = z.object({
  runId: runIdSchema,
  hash: txHashSchema,
  blockNumber: z.string().regex(/^\d+$/).optional(),
  receiptStatus: z.enum(['success', 'reverted']),
  explorerUrl: https.optional().catch(undefined),
  tokenSymbol: z.string().optional(),
  amountFormatted: z.string().optional(),
  perTransactionCapFormatted: z.string().nullable().optional(),
  treasuryBalanceFormatted: z.string().optional(),
  reason: z.string().optional(),
  reasonSource: z.string().optional(),
  hcs: z.object({ topicId: z.string(), sequenceNumber: z.string() }).optional(),
});

export const evidenceSchema = z.object({
  runId: runIdSchema,
  chainId: z.number().int().positive().optional(),
  readyForSubmission: z.boolean(),
  authorized: outcomeSchema.optional(),
  rejected: outcomeSchema.optional(),
  checks: z.array(z.object({ name: z.string(), pass: z.boolean(), detail: z.string() })),
});

export type RunEvidence = z.infer<typeof evidenceSchema>;
type Outcome = z.infer<typeof outcomeSchema>;

export function auditEvents(events: readonly RunEvent[]) {
  const keyed = new Map<string, Extract<RunEvent, { kind: 'audit_published' | 'audit_failed' }>>();
  for (const event of events) {
    if (event.kind !== 'audit_failed' && event.kind !== 'audit_published') continue;
    if (event.kind === 'audit_failed' && keyed.get(event.auditKey)?.kind === 'audit_published') continue;
    keyed.set(event.auditKey, event);
  }
  return [...keyed.values()];
}

export function evidenceIsCorrelated(report: RunEvidence, events: readonly RunEvent[], expectedChainId: number) {
  const { authorized, rejected, runId, chainId } = report;
  if (!authorized || !rejected) return false;

  const sameHash = authorized.hash.toLowerCase() === rejected.hash.toLowerCase();
  if (chainId !== expectedChainId || sameHash) return false;
  const inRun = events.filter((event) => event.runId === runId && event.chainId === chainId);
  const receipts = inRun.filter((event) => event.kind === 'tx_confirmed');
  const matchReceipt = (outcome: Outcome, status: 'success' | 'reverted') =>
    receipts.find(
      (receipt) =>
        outcome.runId === runId &&
        outcome.receiptStatus === status &&
        receipt.status === status &&
        receipt.hash.toLowerCase() === outcome.hash.toLowerCase() &&
        receipt.blockNumber === outcome.blockNumber,
    );
  const success = matchReceipt(authorized, 'success');
  const revert = matchReceipt(rejected, 'reverted');
  if (!success || !revert) return false;
  if (Number(success.id) >= Number(revert.id)) return false;

  const token = success.token?.toLowerCase();
  const recipient = success.recipient?.toLowerCase();
  const sameToken = token && token === revert.token?.toLowerCase();
  const sameRecipient = recipient && recipient === revert.recipient?.toLowerCase();
  if (!sameToken || !sameRecipient) return false;
  const blocked = inRun.find(
    (event) =>
      event.kind === 'tx_blocked' &&
      event.stage === 'onchain' &&
      event.hash?.toLowerCase() === rejected.hash.toLowerCase() &&
      event.reason === 'OVER_TX_CAP' &&
      event.reason === rejected.reason &&
      (event.reasonSource === 'onchain_revert_data' || event.reasonSource === 'parent_block_replay') &&
      event.reasonSource === rejected.reasonSource,
  );
  if (!blocked) return false;

  function hasAudit(outcome: Outcome, sourceEventId: string, result: 'executed' | 'reverted') {
    return inRun.some(
      (event) =>
        event.kind === 'audit_published' &&
        event.hash?.toLowerCase() === outcome.hash.toLowerCase() &&
        event.outcome === result &&
        event.sourceEventId === sourceEventId &&
        event.topicId === outcome.hcs?.topicId &&
        event.sequenceNumber === outcome.hcs.sequenceNumber,
    );
  }
  return (
    hasAudit(authorized, success.id, 'executed') &&
    (hasAudit(rejected, blocked.id, 'reverted') || hasAudit(rejected, revert.id, 'reverted'))
  );
}
