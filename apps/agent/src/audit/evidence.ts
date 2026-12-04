import type { KaiEvent, RevertReasonSource } from '@kai/shared';
import type { Hex } from 'viem';

export interface HcsEvidenceRef {
  topicId: string;
  sequenceNumber: string;
  hcsTransactionId?: string | undefined;
  topicExplorerUrl?: string | undefined;
  messageMirrorUrl?: string | undefined;
}

export interface TransferOutcomeEvidence {
  runId: string;
  hash: Hex;
  blockNumber?: string | undefined;
  receiptStatus: 'success' | 'reverted';
  explorerUrl?: string | undefined;
  tokenSymbol?: string | undefined;
  amount?: string | undefined;
  amountFormatted?: string | undefined;
  perTransactionCap?: string | null | undefined;
  perTransactionCapFormatted?: string | null | undefined;
  treasuryBalance?: string | undefined;
  treasuryBalanceFormatted?: string | undefined;
  reason?: string | undefined;
  reasonSource?: RevertReasonSource | undefined;
  rawRevertData?: Hex | undefined;
  hcs?: HcsEvidenceRef | undefined;
}

export interface EvidenceCheck {
  name: string;
  pass: boolean;
  detail: string;
}

export interface DemoEvidenceReport {
  readyForSubmission: boolean;
  chainId?: number | undefined;
  runId?: string | undefined;
  goal?: string | undefined;
  authorized?: TransferOutcomeEvidence | undefined;
  rejected?: TransferOutcomeEvidence | undefined;
  checks: EvidenceCheck[];
}

function hcsByHash(events: readonly KaiEvent[]): Map<string, HcsEvidenceRef> {
  const map = new Map<string, HcsEvidenceRef>();
  for (const event of events) {
    if (event.kind !== 'audit_published' || !event.hash) continue;
    map.set(event.hash.toLowerCase(), {
      topicId: event.topicId,
      sequenceNumber: event.sequenceNumber,
      hcsTransactionId: event.hcsTransactionId,
      topicExplorerUrl: event.topicExplorerUrl,
      messageMirrorUrl: event.messageMirrorUrl,
    });
  }
  return map;
}

function selectRunId(events: readonly KaiEvent[], explicitRunId?: string): string | undefined {
  if (explicitRunId) return explicitRunId;
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event?.runId && (event.kind === 'tx_confirmed' || event.kind === 'tx_blocked')) {
      return event.runId;
    }
  }
  return undefined;
}

function toBigInt(raw: string | null | undefined): bigint | undefined {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return undefined;
  return BigInt(raw);
}

/**
 * Extracts judge-verifiable evidence for Kai's two-transfer enforcement demo from persisted events:
 * one authorized transfer (`success`) followed by one over-cap transfer (`reverted`, `OVER_TX_CAP`),
 * verifying zero additional token movement on revert, explicit revert provenance, and correlated HCS records.
 */
export function collectDemoEvidence(events: readonly KaiEvent[], explicitRunId?: string): DemoEvidenceReport {
  const runId = selectRunId(events, explicitRunId);
  const runEvents = runId ? events.filter((event) => event.runId === runId) : [];
  const started = runEvents.find((event) => event.kind === 'run_started');
  const chainId = started?.chainId ?? runEvents.find((event) => event.chainId !== undefined)?.chainId;
  const scoped = chainId === undefined ? [] : runEvents.filter((event) => event.chainId === chainId);
  const auditMap = hcsByHash(scoped);

  const successEvent = scoped.find(
    (event): event is Extract<KaiEvent, { kind: 'tx_confirmed' }> =>
      event.kind === 'tx_confirmed' && event.status === 'success',
  );
  const revertedBlock = scoped.find(
    (event): event is Extract<KaiEvent, { kind: 'tx_blocked' }> =>
      event.kind === 'tx_blocked' && event.stage === 'onchain' && Boolean(event.hash),
  );
  const rejectedHash = revertedBlock?.hash;
  const revertedConfirm = rejectedHash
    ? scoped.find(
        (event): event is Extract<KaiEvent, { kind: 'tx_confirmed' }> =>
          event.kind === 'tx_confirmed' &&
          event.status === 'reverted' &&
          event.hash.toLowerCase() === rejectedHash.toLowerCase(),
      )
    : undefined;

  const authorized: TransferOutcomeEvidence | undefined =
    runId && successEvent
      ? {
          runId,
          hash: successEvent.hash,
          blockNumber: successEvent.blockNumber,
          receiptStatus: 'success',
          explorerUrl: successEvent.explorerUrl,
          tokenSymbol: successEvent.tokenSymbol,
          amount: successEvent.amount,
          amountFormatted: successEvent.amountFormatted,
          perTransactionCap: successEvent.perTransactionCap,
          perTransactionCapFormatted: successEvent.perTransactionCapFormatted,
          treasuryBalance: successEvent.treasuryBalance,
          treasuryBalanceFormatted: successEvent.treasuryBalanceFormatted,
          hcs: auditMap.get(successEvent.hash.toLowerCase()),
        }
      : undefined;

  const rejected: TransferOutcomeEvidence | undefined =
    runId && rejectedHash && revertedBlock && revertedConfirm
      ? {
          runId,
          hash: rejectedHash,
          blockNumber: revertedConfirm.blockNumber,
          receiptStatus: 'reverted',
          explorerUrl: revertedBlock.explorerUrl ?? revertedConfirm.explorerUrl,
          tokenSymbol: revertedBlock.tokenSymbol ?? revertedConfirm.tokenSymbol,
          amount: revertedBlock.amount ?? revertedConfirm.amount,
          amountFormatted: revertedBlock.amountFormatted ?? revertedConfirm.amountFormatted,
          perTransactionCap: revertedBlock.perTransactionCap ?? revertedConfirm.perTransactionCap,
          perTransactionCapFormatted:
            revertedBlock.perTransactionCapFormatted ?? revertedConfirm.perTransactionCapFormatted,
          treasuryBalance: revertedBlock.treasuryBalance ?? revertedConfirm.treasuryBalance,
          treasuryBalanceFormatted: revertedBlock.treasuryBalanceFormatted ?? revertedConfirm.treasuryBalanceFormatted,
          reason: revertedBlock.reason,
          reasonSource: revertedBlock.reasonSource,
          rawRevertData: revertedBlock.rawRevertData,
          hcs: auditMap.get(rejectedHash.toLowerCase()),
        }
      : undefined;

  const checks: EvidenceCheck[] = [];

  checks.push({
    name: 'authorized_receipt',
    pass: Boolean(authorized),
    detail: authorized
      ? `Confirmed tx ${authorized.hash} (block ${authorized.blockNumber ?? 'unknown'})`
      : 'No confirmed authorized transfer found in run',
  });

  checks.push({
    name: 'reverted_receipt',
    pass: Boolean(rejected),
    detail: rejected
      ? `Reverted tx ${rejected.hash} (block ${rejected.blockNumber ?? 'unknown'})`
      : rejectedHash
        ? `No matching reverted receipt for tx ${rejectedHash} in this run and chain`
        : 'No on-chain blocked transfer found in run',
  });

  const attributable =
    rejected?.reason === 'OVER_TX_CAP' &&
    (rejected.reasonSource === 'onchain_revert_data' || rejected.reasonSource === 'parent_block_replay');
  checks.push({
    name: 'attributable_over_tx_cap',
    pass: attributable,
    detail: attributable
      ? `OVER_TX_CAP attributed via ${rejected.reasonSource}${rejected.rawRevertData ? ` (${rejected.rawRevertData})` : ''}`
      : `Revert reason=${rejected?.reason ?? 'missing'}, source=${rejected?.reasonSource ?? 'missing'} (generic failed receipt cannot establish OVER_TX_CAP)`,
  });

  const authBalance = toBigInt(authorized?.treasuryBalance);
  const rejBalance = toBigInt(rejected?.treasuryBalance);
  const zeroAdditionalMoved = authBalance !== undefined && rejBalance !== undefined && authBalance === rejBalance;
  checks.push({
    name: 'reverted_moved_zero_tokens',
    pass: zeroAdditionalMoved,
    detail: zeroAdditionalMoved
      ? `Treasury balance stayed at ${rejected?.treasuryBalanceFormatted ?? rejBalance.toString()} ${rejected?.tokenSymbol ?? ''} after revert`.trim()
      : `Could not verify unchanged treasury balance (after success=${authorized?.treasuryBalance ?? 'missing'}, after revert=${rejected?.treasuryBalance ?? 'missing'})`,
  });

  const authAmount = toBigInt(authorized?.amount);
  const rejAmount = toBigInt(rejected?.amount);
  const cap = toBigInt(rejected?.perTransactionCap ?? authorized?.perTransactionCap);
  const capBracketed =
    authAmount !== undefined && rejAmount !== undefined && cap !== undefined && authAmount <= cap && rejAmount > cap;
  checks.push({
    name: 'cap_and_amounts_preserved',
    pass: capBracketed,
    detail: capBracketed
      ? `Authorized ${authorized?.amountFormatted ?? authAmount} <= cap ${rejected?.perTransactionCapFormatted ?? cap} < rejected ${rejected?.amountFormatted ?? rejAmount}`
      : 'Requested amounts and active per-transaction cap were not both captured and bracketed',
  });

  const hasHcsBoth = Boolean(authorized?.hcs && rejected?.hcs);
  checks.push({
    name: 'hcs_audit_trail_both',
    pass: hasHcsBoth,
    detail: hasHcsBoth
      ? `HCS topic ${authorized?.hcs?.topicId}: authorized seq #${authorized?.hcs?.sequenceNumber}, reverted seq #${rejected?.hcs?.sequenceNumber}`
      : `Missing HCS references (authorized=${authorized?.hcs ? 'ok' : 'missing'}, reverted=${rejected?.hcs ? 'ok' : 'missing'})`,
  });

  return {
    readyForSubmission: checks.every((check) => check.pass),
    chainId,
    runId,
    goal: started?.goal,
    authorized,
    rejected,
    checks,
  };
}

/** Formats a collected evidence report as submission-ready Markdown for ETHGlobal judges. */
export function formatEvidenceMarkdown(report: DemoEvidenceReport): string {
  const fmtAmount = (value?: string | null, symbol?: string) => {
    if (value === null) return 'Unlimited';
    if (value === undefined) return 'n/a';
    return symbol ? `${value} ${symbol}` : value;
  };
  const fmtTx = (entry: TransferOutcomeEvidence | undefined) => {
    if (!entry) return '_Missing_';
    return entry.explorerUrl ? `[${entry.hash}](${entry.explorerUrl})` : `\`${entry.hash}\``;
  };
  const fmtHcs = (ref: HcsEvidenceRef | undefined) => {
    if (!ref) return '_Missing_';
    const topic = ref.topicExplorerUrl ? `[${ref.topicId}](${ref.topicExplorerUrl})` : `\`${ref.topicId}\``;
    const seq = ref.messageMirrorUrl ? `[#${ref.sequenceNumber}](${ref.messageMirrorUrl})` : `#${ref.sequenceNumber}`;
    return `${topic} / seq ${seq}`;
  };

  const lines = [
    '# Kai ETHGlobal Demo Evidence',
    '',
    `- **Chain ID:** ${report.chainId ?? 'unknown'}`,
    `- **Run ID:** \`${report.runId ?? 'none'}\``,
    `- **Submission readiness:** ${report.readyForSubmission ? 'READY' : 'INCOMPLETE'}`,
    '',
    '| Attempt | Receipt status | Amount | Active cap | Treasury balance after | Reason / source | Public receipt | HCS audit |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    `| Authorized | ${report.authorized?.receiptStatus ?? 'missing'} | ${fmtAmount(report.authorized?.amountFormatted, report.authorized?.tokenSymbol)} | ${fmtAmount(report.authorized?.perTransactionCapFormatted, report.authorized?.tokenSymbol)} | ${fmtAmount(report.authorized?.treasuryBalanceFormatted, report.authorized?.tokenSymbol)} | OK | ${fmtTx(report.authorized)} | ${fmtHcs(report.authorized?.hcs)} |`,
    `| Over-cap | ${report.rejected?.receiptStatus ?? 'missing'} | ${fmtAmount(report.rejected?.amountFormatted, report.rejected?.tokenSymbol)} | ${fmtAmount(report.rejected?.perTransactionCapFormatted, report.rejected?.tokenSymbol)} | ${fmtAmount(report.rejected?.treasuryBalanceFormatted, report.rejected?.tokenSymbol)} | ${report.rejected?.reason ?? 'missing'} (${report.rejected?.reasonSource ?? 'missing'}) | ${fmtTx(report.rejected)} | ${fmtHcs(report.rejected?.hcs)} |`,
    '',
    '## Verification checks',
    '',
    ...report.checks.map((check) => `- [${check.pass ? 'x' : ' '}] **${check.name}:** ${check.detail}`),
  ];

  return lines.join('\n');
}
