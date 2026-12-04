import { encodeFunctionData, keccak256, type Address, type Hex, type TransactionReceipt } from 'viem';
import { actionLabel, selectorOf, txExplorerUrl } from '@kai/shared';
import type { PreparedCall } from '../actions/types.ts';
import type { EventBus, PendingTransaction } from '../events/bus.ts';
import type { Logger } from '../logger.ts';
import type { ChainContext } from './clients.ts';
import type { MandateService } from './mandate.ts';
import { accountExecutionAbi, describeRevert } from './revert.ts';

export type BlockStage = 'preflight' | 'simulation' | 'onchain';

export type ExecutionResult =
  | { status: 'executed'; hash: Hex; blockNumber: string; explorerUrl: string | undefined }
  | { status: 'pending'; hash: Hex }
  | { status: 'reconciled'; hash: Hex; receiptStatus: TransactionReceipt['status'] }
  | { status: 'blocked'; stage: BlockStage; reason: string; hash?: Hex | undefined };

/** Gas limit used when the demo mode skips estimation, so a call the mandate blocks is still mined and reverts. */
const ENFORCEMENT_DEMO_GAS = 600_000n;

interface ExecutionContext {
  principal: Address;
  executor: Address;
  runId?: string | undefined;
}

/**
 * Runs a prepared call through the executor: the principal's EOA delegated to the AgentExecutor with EIP-7702, or the
 * principal's StandaloneExecutor on chains without EIP-7702. Preflight canExecute against the principal's mandate,
 * eth_call simulation, then the transaction. Every step is published on the event bus.
 * Calls are sequential: the agent waits for each receipt before the next send (one in-flight transaction).
 */
export class ExecutionService {
  private busy = false;
  constructor(
    private readonly deps: {
      chain: ChainContext;
      mandate: MandateService;
      bus: EventBus;
      logger: Logger;
      enforcementDemo: boolean;
    },
  ) {}

  async execute(call: PreparedCall, context: ExecutionContext): Promise<ExecutionResult> {
    if (this.busy) return { status: 'blocked', stage: 'preflight', reason: 'EXECUTION_IN_PROGRESS' };
    this.busy = true;
    try {
      const pending = this.deps.bus.pendingTransaction(this.deps.chain.chainId);
      return pending ? await this.reconcile(pending) : await this.executeNew(call, context);
    } finally {
      this.busy = false;
    }
  }

  /** Checks the original receipt without starting or broadcasting a new action. */
  async reconcilePending(): Promise<void> {
    if (this.busy) return;
    const pending = this.deps.bus.pendingTransaction(this.deps.chain.chainId);
    if (!pending) return;
    this.busy = true;
    try {
      await this.reconcile(pending);
    } finally {
      this.busy = false;
    }
  }

  private async executeNew(call: PreparedCall, context: ExecutionContext): Promise<ExecutionResult> {
    const { chain, mandate, bus, enforcementDemo } = this.deps;
    const { agent, walletClient, publicClient, chainId } = chain;
    if (!agent || !walletClient) {
      throw new Error('AGENT_PRIVATE_KEY is not configured: the agent cannot sign transactions.');
    }
    const action = actionLabel(selectorOf(call.data));
    const common = { runId: context.runId, chainId, target: call.target, action };
    const blocked = (stage: BlockStage, reason: string, hash?: Hex): ExecutionResult => {
      bus.publish({ kind: 'tx_blocked', ...common, stage, reason, ...(hash ? { hash } : {}) });
      return { status: 'blocked', stage, reason, hash };
    };

    try {
      await chain.checkExecutionAccount?.(context);
    } catch (error) {
      return blocked('preflight', describeRevert(error));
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
    if (!check.ok) return blocked('preflight', check.reason);
    if (!enforcementDemo) {
      try {
        await this.simulateCall(call, context.executor);
      } catch (error) {
        return blocked('simulation', describeRevert(error));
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
    const pending = { ...common, hash, ...(explorerUrl ? { explorerUrl } : {}) };
    // Persist the locally derived hash before any RPC can broadcast this signed transaction.
    try {
      bus.publish({ kind: 'tx_pending', ...pending });
    } catch {
      this.deps.logger.warn({ hash }, 'Could not persist transaction before broadcast');
      return { status: 'blocked', stage: 'preflight', reason: 'TX_JOURNAL_UNAVAILABLE' };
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
    if (!this.confirm(pending, receipt)) return { status: 'pending', hash };
    if (receipt.status === 'reverted') {
      return blocked('onchain', await this.explainRevert(call, context.executor, receipt.blockNumber), hash);
    }
    return { status: 'executed', hash, blockNumber: receipt.blockNumber.toString(), explorerUrl };
  }

  private async reconcile(pending: PendingTransaction): Promise<ExecutionResult> {
    try {
      const receipt = await this.deps.chain.publicClient.getTransactionReceipt({ hash: pending.hash });
      if (this.confirm(pending, receipt)) {
        return { status: 'reconciled', hash: pending.hash, receiptStatus: receipt.status };
      }
    } catch {
      // Retain the original hash for the next reconciliation attempt.
    }
    return { status: 'pending', hash: pending.hash };
  }

  private confirm(
    pending: Pick<PendingTransaction, 'runId' | 'chainId' | 'hash' | 'explorerUrl'>,
    receipt: TransactionReceipt,
  ): boolean {
    const { hash, runId, chainId, explorerUrl } = pending;
    try {
      this.deps.bus.publish({
        kind: 'tx_confirmed',
        runId,
        chainId,
        hash,
        blockNumber: receipt.blockNumber.toString(),
        status: receipt.status,
        ...(explorerUrl ? { explorerUrl } : {}),
      });
      return true;
    } catch {
      this.deps.logger.warn({ hash }, 'Transaction receipt could not be recorded');
      return false;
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
   * Best-effort diagnosis from the parent block. Its timestamp and state can differ from the mined transaction.
   */
  private async explainRevert(call: PreparedCall, executor: Address, blockNumber: bigint): Promise<string> {
    try {
      await this.simulateCall(call, executor, blockNumber - 1n);
      return 'REVERTED';
    } catch (error) {
      return describeRevert(error);
    }
  }
}
