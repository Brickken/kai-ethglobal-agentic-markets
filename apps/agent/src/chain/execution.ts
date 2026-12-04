import {
  decodeFunctionData,
  encodeFunctionData,
  formatUnits,
  isAddressEqual,
  keccak256,
  maxUint256,
  type Address,
  type Hex,
  type TransactionReceipt,
} from 'viem';
import { actionLabel, selectorOf, txExplorerUrl, type RevertReasonSource } from '@kai/shared';
import type { PreparedCall } from '../actions/types.ts';
import type { EventBus, PendingTransaction, UnexplainedRevertedTransaction } from '../events/bus.ts';
import type { Logger } from '../logger.ts';
import type { ChainContext } from './clients.ts';
import type { HederaMirrorClient } from './hederaMirror.ts';
import type { MandateService } from './mandate.ts';
import { accountExecutionAbi, decodeRevertData, describeRevert } from './revert.ts';
import type { TokenService } from './tokens.ts';

export type BlockStage = 'preflight' | 'simulation' | 'onchain';

export interface TransferEvidence {
  token?: Address | undefined;
  tokenSymbol?: string | undefined;
  tokenDecimals?: number | undefined;
  recipient?: Address | undefined;
  amount?: string | undefined;
  amountFormatted?: string | undefined;
  perTransactionCap?: string | null | undefined;
  perTransactionCapFormatted?: string | null | undefined;
}

export interface TreasuryBalanceEvidence {
  treasuryBalance?: string | undefined;
  treasuryBalanceFormatted?: string | undefined;
}

export interface RevertExplanation {
  reason: string;
  reasonSource: RevertReasonSource;
  rawRevertData?: Hex | undefined;
}

export type ExecutionResult =
  | ({
      status: 'executed';
      hash: Hex;
      blockNumber: string;
      explorerUrl: string | undefined;
    } & TransferEvidence &
      TreasuryBalanceEvidence)
  | { status: 'pending'; hash: Hex }
  | ({
      status: 'reconciled';
      hash: Hex;
      receiptStatus: TransactionReceipt['status'];
      reason?: string | undefined;
      reasonSource?: RevertReasonSource | undefined;
    } & TreasuryBalanceEvidence)
  | ({
      status: 'blocked';
      stage: BlockStage;
      reason: string;
      reasonSource: RevertReasonSource;
      hash?: Hex | undefined;
      explorerUrl?: string | undefined;
      rawRevertData?: Hex | undefined;
    } & TransferEvidence &
      TreasuryBalanceEvidence);

/** Gas limit used when the demo mode skips estimation, so a call the mandate blocks is still mined and reverts. */
const ENFORCEMENT_DEMO_GAS = 600_000n;

interface ExecutionContext {
  principal: Address;
  executor: Address;
  runId?: string | undefined;
}

function compact<T extends Record<string, unknown>>(fields: T): Partial<T> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as Partial<T>;
}

function transferFieldsFromEvent(
  event: Pick<
    PendingTransaction,
    | 'token'
    | 'tokenSymbol'
    | 'tokenDecimals'
    | 'recipient'
    | 'amount'
    | 'amountFormatted'
    | 'perTransactionCap'
    | 'perTransactionCapFormatted'
  >,
): TransferEvidence {
  return compact({
    token: event.token,
    tokenSymbol: event.tokenSymbol,
    tokenDecimals: event.tokenDecimals,
    recipient: event.recipient,
    amount: event.amount,
    amountFormatted: event.amountFormatted,
    perTransactionCap: event.perTransactionCap,
    perTransactionCapFormatted: event.perTransactionCapFormatted,
  });
}

/**
 * Runs a prepared call through the executor: the principal's EOA delegated to the AgentExecutor with EIP-7702, or the
 * principal's StandaloneExecutor on chains without EIP-7702. Preflight canExecute against the principal's mandate,
 * eth_call simulation, then the transaction. Every step is published on the event bus.
 * Calls are sequential: the agent waits for each receipt before the next send (one in-flight transaction).
 */
export class ExecutionService {
  private busy = false;
  private reconciling: Promise<void> | undefined;

  constructor(
    private readonly deps: {
      chain: ChainContext;
      mandate: MandateService;
      bus: EventBus;
      logger: Logger;
      enforcementDemo: boolean;
      tokens?: TokenService | undefined;
      mirrorNode?: Pick<HederaMirrorClient, 'getContractRevertData'> | undefined;
      revertLookupOptions?: { retries?: number; retryDelayMs?: number } | undefined;
    },
  ) {}

  async execute(call: PreparedCall, context: ExecutionContext): Promise<ExecutionResult> {
    if (this.busy) {
      return { status: 'blocked', stage: 'preflight', reason: 'EXECUTION_IN_PROGRESS', reasonSource: 'preflight' };
    }
    this.busy = true;
    try {
      const pending = this.deps.bus.pendingTransaction(this.deps.chain.chainId);
      if (pending) {
        return await this.reconcile(pending);
      }
      await this.resolveUnexplainedRevert();
      return await this.executeNew(call, context);
    } finally {
      this.busy = false;
    }
  }

  /**
   * Checks the original receipt without starting or broadcasting a new action.
   * Also finishes explaining any reverted tx_confirmed left incomplete by a crash.
   * Concurrent callers share the same in-flight reconciliation.
   */
  async reconcilePending(): Promise<void> {
    if (this.reconciling) {
      return this.reconciling;
    }
    if (this.busy) return;
    const chainId = this.deps.chain.chainId;
    const pending = this.deps.bus.pendingTransaction(chainId);
    const unexplained = this.deps.bus.unexplainedRevertedTransaction(chainId);
    if (!pending && !unexplained) return;

    this.busy = true;
    const run = (async () => {
      try {
        if (pending) {
          await this.reconcile(pending);
        }
        await this.resolveUnexplainedRevert();
      } finally {
        this.busy = false;
        this.reconciling = undefined;
      }
    })();
    this.reconciling = run;
    return run;
  }

  private async executeNew(call: PreparedCall, context: ExecutionContext): Promise<ExecutionResult> {
    const { chain, mandate, bus, enforcementDemo } = this.deps;
    const { agent, walletClient, publicClient, chainId } = chain;
    if (!agent || !walletClient) {
      throw new Error('AGENT_PRIVATE_KEY is not configured: the agent cannot sign transactions.');
    }
    const action = actionLabel(selectorOf(call.data));
    const evidence = await this.resolveTransferEvidence(call, context.principal, agent.address);
    const common = { runId: context.runId, chainId, target: call.target, action };

    const blocked = (
      stage: BlockStage,
      explanation: RevertExplanation,
      extras?: { hash?: Hex | undefined; explorerUrl?: string | undefined; balance?: TreasuryBalanceEvidence },
    ): ExecutionResult => {
      const hash = extras?.hash;
      const explorerUrl = extras?.explorerUrl;
      const balance = extras?.balance ?? {};
      bus.publish({
        kind: 'tx_blocked',
        ...common,
        stage,
        reason: explanation.reason,
        reasonSource: explanation.reasonSource,
        ...(explanation.rawRevertData ? { rawRevertData: explanation.rawRevertData } : {}),
        ...(hash ? { hash } : {}),
        ...(explorerUrl ? { explorerUrl } : {}),
        ...evidence,
        ...balance,
      });
      return {
        status: 'blocked',
        stage,
        reason: explanation.reason,
        reasonSource: explanation.reasonSource,
        hash,
        ...(explorerUrl ? { explorerUrl } : {}),
        ...(explanation.rawRevertData ? { rawRevertData: explanation.rawRevertData } : {}),
        ...evidence,
        ...balance,
      };
    };

    try {
      await chain.checkExecutionAccount?.(context);
    } catch (error) {
      return blocked('preflight', { reason: describeRevert(error), reasonSource: 'preflight' });
    }

    const check = await mandate.canExecute({
      agent: agent.address,
      principal: context.principal,
      target: call.target,
      data: call.data,
      flows: call.flows,
      requiredAddresses: call.requiredAddresses,
      enforcementDemo,
    });
    if (!enforcementDemo || !check.ok) {
      bus.publish({ kind: 'mandate_checked', ...common, ok: check.ok, reason: check.reason });
    }
    if (!check.ok) {
      return blocked('preflight', { reason: check.reason, reasonSource: 'preflight' });
    }
    if (!enforcementDemo) {
      try {
        await this.simulateCall(call, context.executor);
      } catch (error) {
        return blocked('simulation', { reason: describeRevert(error), reasonSource: 'simulation' });
      }
    }

    const request = await walletClient.prepareTransactionRequest({
      to: context.executor,
      data: encodeFunctionData({ abi: accountExecutionAbi, functionName: 'execute', args: [call.target, call.data] }),
      ...(enforcementDemo ? { gas: ENFORCEMENT_DEMO_GAS } : {}),
    });
    const serializedTransaction = await walletClient.signTransaction(request);
    const hash = keccak256(serializedTransaction);
    const explorerUrl = txExplorerUrl(chainId, hash);
    const pending = {
      ...common,
      hash,
      executor: context.executor,
      ...(explorerUrl ? { explorerUrl } : {}),
      ...evidence,
    };
    // Persist the locally derived hash before any RPC can broadcast this signed transaction.
    try {
      bus.publish({ kind: 'tx_pending', ...pending });
    } catch {
      this.deps.logger.warn({ hash }, 'Could not persist transaction before broadcast');
      return { status: 'blocked', stage: 'preflight', reason: 'TX_JOURNAL_UNAVAILABLE', reasonSource: 'preflight' };
    }
    try {
      await walletClient.sendRawTransaction({ serializedTransaction });
    } catch {
      this.deps.logger.warn({ hash }, 'Transaction broadcast outcome is unknown');
      return { status: 'pending', hash };
    }

    try {
      bus.publish({ kind: 'tx_submitted', ...pending });
    } catch {
      this.deps.logger.warn({ hash }, 'Transaction submitted event could not be recorded');
    }

    let receipt: TransactionReceipt;
    try {
      receipt = await publicClient.waitForTransactionReceipt({ hash, checkReplacement: false, timeout: 30_000 });
    } catch {
      this.deps.logger.warn({ hash }, 'Transaction receipt is not available');
      return { status: 'pending', hash };
    }
    const balance = await this.readTreasuryBalance(evidence.token, evidence.recipient, evidence.tokenDecimals);
    if (!this.confirm(pending, receipt, balance)) return { status: 'pending', hash };
    if (receipt.status === 'reverted') {
      const explanation = await this.explainRevert({
        hash,
        blockNumber: receipt.blockNumber,
        call,
        executor: context.executor,
      });
      return blocked('onchain', explanation, { hash, explorerUrl, balance });
    }
    return {
      status: 'executed',
      hash,
      blockNumber: receipt.blockNumber.toString(),
      explorerUrl,
      ...evidence,
      ...balance,
    };
  }

  private async reconcile(pending: PendingTransaction): Promise<ExecutionResult> {
    try {
      const receipt = await this.deps.chain.publicClient.getTransactionReceipt({ hash: pending.hash });
      const balance = await this.readTreasuryBalance(pending.token, pending.recipient, pending.tokenDecimals);
      if (!this.confirm(pending, receipt, balance)) {
        return { status: 'pending', hash: pending.hash };
      }
      if (receipt.status === 'reverted') {
        const explanation = await this.explainRevert({
          hash: pending.hash,
          blockNumber: receipt.blockNumber,
          executor: pending.executor,
        });
        this.publishRecoveredRevert({
          runId: pending.runId,
          chainId: pending.chainId ?? this.deps.chain.chainId,
          target: pending.target,
          action: pending.action,
          hash: pending.hash,
          explorerUrl: pending.explorerUrl ?? txExplorerUrl(pending.chainId ?? this.deps.chain.chainId, pending.hash),
          evidence: transferFieldsFromEvent(pending),
          balance,
          explanation,
        });
        return {
          status: 'reconciled',
          hash: pending.hash,
          receiptStatus: receipt.status,
          reason: explanation.reason,
          reasonSource: explanation.reasonSource,
          ...balance,
        };
      }
      return { status: 'reconciled', hash: pending.hash, receiptStatus: receipt.status, ...balance };
    } catch {
      // Retain the original hash for the next reconciliation attempt.
    }
    return { status: 'pending', hash: pending.hash };
  }

  private async resolveUnexplainedRevert(): Promise<void> {
    const entry = this.deps.bus.unexplainedRevertedTransaction(this.deps.chain.chainId);
    if (!entry) return;
    await this.explainAndPublishUnexplained(entry);
  }

  private async explainAndPublishUnexplained(entry: UnexplainedRevertedTransaction): Promise<void> {
    const { confirmed, submitted } = entry;
    const target = confirmed.target ?? submitted?.target;
    const action = confirmed.action ?? submitted?.action;
    if (!target || !action) {
      return;
    }
    const evidence = {
      ...transferFieldsFromEvent(submitted ?? {}),
      ...transferFieldsFromEvent(confirmed),
    };
    const balance: TreasuryBalanceEvidence =
      confirmed.treasuryBalance !== undefined
        ? compact({
            treasuryBalance: confirmed.treasuryBalance,
            treasuryBalanceFormatted: confirmed.treasuryBalanceFormatted,
          })
        : await this.readTreasuryBalance(evidence.token, evidence.recipient, evidence.tokenDecimals);
    const blockNumber = /^\d+$/.test(confirmed.blockNumber) ? BigInt(confirmed.blockNumber) : 0n;
    const explanation = await this.explainRevert({
      hash: confirmed.hash,
      blockNumber,
      executor: submitted?.executor,
    });
    const chainId = confirmed.chainId ?? this.deps.chain.chainId;
    this.publishRecoveredRevert({
      runId: confirmed.runId ?? submitted?.runId,
      chainId,
      target,
      action,
      hash: confirmed.hash,
      explorerUrl: confirmed.explorerUrl ?? submitted?.explorerUrl ?? txExplorerUrl(chainId, confirmed.hash),
      evidence,
      balance,
      explanation,
    });
  }

  private publishRecoveredRevert(params: {
    runId?: string | undefined;
    chainId: number;
    target: Address;
    action: Hex;
    hash: Hex;
    explorerUrl?: string | undefined;
    evidence: TransferEvidence;
    balance: TreasuryBalanceEvidence;
    explanation: RevertExplanation;
  }): void {
    try {
      this.deps.bus.publish({
        kind: 'tx_blocked',
        runId: params.runId,
        chainId: params.chainId,
        stage: 'onchain',
        target: params.target,
        action: params.action,
        reason: params.explanation.reason,
        reasonSource: params.explanation.reasonSource,
        ...(params.explanation.rawRevertData ? { rawRevertData: params.explanation.rawRevertData } : {}),
        hash: params.hash,
        ...(params.explorerUrl ? { explorerUrl: params.explorerUrl } : {}),
        ...params.evidence,
        ...params.balance,
      });
    } catch {
      this.deps.logger.warn({ hash: params.hash }, 'Recovered revert explanation could not be recorded');
    }
  }

  private confirm(
    pending: Pick<
      PendingTransaction,
      | 'runId'
      | 'chainId'
      | 'hash'
      | 'target'
      | 'action'
      | 'explorerUrl'
      | 'token'
      | 'tokenSymbol'
      | 'tokenDecimals'
      | 'recipient'
      | 'amount'
      | 'amountFormatted'
      | 'perTransactionCap'
      | 'perTransactionCapFormatted'
    >,
    receipt: TransactionReceipt,
    balance: TreasuryBalanceEvidence = {},
  ): boolean {
    const { hash, runId, chainId, target, action, explorerUrl } = pending;
    const evidence = transferFieldsFromEvent(pending);
    try {
      this.deps.bus.publish({
        kind: 'tx_confirmed',
        runId,
        chainId,
        hash,
        target,
        action,
        blockNumber: receipt.blockNumber.toString(),
        status: receipt.status,
        ...(explorerUrl ? { explorerUrl } : {}),
        ...evidence,
        ...balance,
      });
      return true;
    } catch {
      this.deps.logger.warn({ hash }, 'Transaction receipt could not be recorded');
      return false;
    }
  }

  private async resolveTransferEvidence(
    call: PreparedCall,
    principal: Address,
    agent: Address,
  ): Promise<TransferEvidence> {
    if (!call.transfer) {
      return {};
    }
    const { token, recipient, amount } = call.transfer;
    const [tokenInfo, mandateView] = await Promise.all([
      this.deps.tokens?.info(token).catch(() => undefined),
      typeof this.deps.mandate.getMandate === 'function'
        ? this.deps.mandate.getMandate({ agent, principal, target: call.target }).catch(() => undefined)
        : Promise.resolve(undefined),
    ]);
    const decimals = tokenInfo?.decimals;
    const symbol = tokenInfo?.symbol;
    const outflowLimit = mandateView?.limits.find(
      (limit) => limit.direction === 'OUTFLOW' && isAddressEqual(limit.asset, token),
    );
    const cap =
      outflowLimit === undefined
        ? undefined
        : outflowLimit.maxTransactionValue === maxUint256
          ? null
          : outflowLimit.maxTransactionValue;

    return compact({
      token,
      tokenSymbol: symbol,
      tokenDecimals: decimals,
      recipient,
      amount: amount.toString(),
      amountFormatted: decimals !== undefined ? formatUnits(amount, decimals) : undefined,
      perTransactionCap: cap === undefined ? undefined : cap === null ? null : cap.toString(),
      perTransactionCapFormatted:
        cap === undefined
          ? undefined
          : cap === null
            ? null
            : decimals !== undefined
              ? formatUnits(cap, decimals)
              : undefined,
    });
  }

  private async readTreasuryBalance(
    token?: Address,
    recipient?: Address,
    knownDecimals?: number,
  ): Promise<TreasuryBalanceEvidence> {
    if (!token || !recipient || !this.deps.tokens) {
      return {};
    }
    try {
      const balance = await this.deps.tokens.balanceOf(token, recipient);
      const decimals = knownDecimals ?? (await this.deps.tokens.info(token).catch(() => undefined))?.decimals;
      return compact({
        treasuryBalance: balance.toString(),
        treasuryBalanceFormatted: decimals !== undefined ? formatUnits(balance, decimals) : undefined,
      });
    } catch {
      return {};
    }
  }

  private async simulateCall(call: PreparedCall, executor: Address, blockNumber?: bigint): Promise<void> {
    const { agent, publicClient } = this.deps.chain;
    await publicClient.simulateContract({
      address: executor,
      abi: accountExecutionAbi,
      functionName: 'execute',
      args: [call.target, call.data],
      account: agent,
      ...(blockNumber !== undefined ? { blockNumber } : {}),
    });
  }

  /**
   * Resolves why a mined transaction reverted, recording the provenance of the explanation:
   * 1. Original on-chain contract revert data (e.g. Hedera Mirror Node contract result),
   * 2. Best-effort replay against the parent block (explicitly labeled as replay-derived),
   * 3. Generic receipt status (never fabricating a mandate reason from a failed receipt alone).
   */
  private async explainRevert(options: {
    hash: Hex;
    blockNumber: bigint;
    call?: PreparedCall | undefined;
    executor?: Address | undefined;
  }): Promise<RevertExplanation> {
    const { hash, blockNumber, call, executor } = options;
    let rawRevertData: Hex | undefined;

    if (this.deps.mirrorNode) {
      const mirror = await this.deps.mirrorNode
        .getContractRevertData(hash, this.deps.revertLookupOptions)
        .catch(() => undefined);
      if (mirror?.rawRevertData) {
        rawRevertData = mirror.rawRevertData;
        const decoded = decodeRevertData(rawRevertData);
        if (decoded !== 'UNKNOWN_REVERT') {
          return { reason: decoded, reasonSource: 'onchain_revert_data', rawRevertData };
        }
      }
    }

    if (blockNumber > 0n) {
      const parentBlock = blockNumber - 1n;
      if (call && executor) {
        try {
          await this.simulateCall(call, executor, parentBlock);
          return {
            reason: 'REVERTED',
            reasonSource: 'receipt_status',
            ...(rawRevertData ? { rawRevertData } : {}),
          };
        } catch (error) {
          return {
            reason: describeRevert(error),
            reasonSource: 'parent_block_replay',
            ...(rawRevertData ? { rawRevertData } : {}),
          };
        }
      }
      const replayed = await this.replayMinedTransaction(hash, parentBlock);
      if (replayed) {
        return {
          reason: replayed,
          reasonSource: 'parent_block_replay',
          ...(rawRevertData ? { rawRevertData } : {}),
        };
      }
    }

    return {
      reason: 'REVERTED',
      reasonSource: 'receipt_status',
      ...(rawRevertData ? { rawRevertData } : {}),
    };
  }

  /** Reconstructs and replays a previously broadcast execute() transaction against its parent block after restart. */
  private async replayMinedTransaction(hash: Hex, parentBlock: bigint): Promise<string | undefined> {
    const { publicClient } = this.deps.chain;
    if (typeof publicClient.getTransaction !== 'function') {
      return undefined;
    }
    try {
      const tx = await publicClient.getTransaction({ hash });
      if (!tx?.to || !tx.input || tx.input === '0x') {
        return undefined;
      }
      try {
        const decoded = decodeFunctionData({ abi: accountExecutionAbi, data: tx.input });
        if (decoded.functionName === 'execute') {
          try {
            await publicClient.simulateContract({
              address: tx.to,
              abi: accountExecutionAbi,
              functionName: 'execute',
              args: decoded.args,
              account: tx.from,
              blockNumber: parentBlock,
            });
            return undefined;
          } catch (error) {
            return describeRevert(error);
          }
        }
      } catch {
        // Fall through to raw eth_call replay if calldata does not match execute().
      }
      if (typeof publicClient.call === 'function') {
        try {
          await publicClient.call({
            account: tx.from,
            to: tx.to,
            data: tx.input,
            blockNumber: parentBlock,
          });
          return undefined;
        } catch (error) {
          return describeRevert(error);
        }
      }
    } catch {
      return undefined;
    }
    return undefined;
  }
}
