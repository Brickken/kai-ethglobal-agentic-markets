import type { Address, Hex } from 'viem';
import { actionLabel, selectorOf, txExplorerUrl } from '@kai/shared';
import type { PreparedCall } from '../actions/types.ts';
import type { EventBus } from '../events/bus.ts';
import type { Logger } from '../logger.ts';
import type { ChainContext } from './clients.ts';
import type { MandateService } from './mandate.ts';
import { accountExecutionAbi, describeRevert } from './revert.ts';

export type BlockStage = 'preflight' | 'simulation' | 'onchain';

export type ExecutionResult =
  | { status: 'executed'; hash: Hex; blockNumber: string; explorerUrl: string | undefined }
  | { status: 'blocked'; stage: BlockStage; reason: string; hash?: Hex | undefined };

/** Gas limit used when the demo mode skips estimation, so a call the mandate blocks is still mined and reverts. */
const ENFORCEMENT_DEMO_GAS = 600_000n;

/**
 * Runs a prepared call through the principal's account (EIP-7702 delegated to the RAMS AgentExecutor):
 * preflight canExecute, eth_call simulation, then the transaction. Every step is published on the event bus.
 * Calls are sequential: the agent waits for each receipt before the next send (one in-flight transaction).
 */
export class ExecutionService {
  constructor(
    private readonly deps: {
      chain: ChainContext;
      mandate: MandateService;
      bus: EventBus;
      logger: Logger;
      enforcementDemo: boolean;
    },
  ) {}

  async execute(
    call: PreparedCall,
    context: { principal: Address; runId?: string | undefined },
  ): Promise<ExecutionResult> {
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

    if (!enforcementDemo) {
      const check = await mandate.canExecute({
        agent: agent.address,
        principal: context.principal,
        target: call.target,
        data: call.data,
        flows: call.flows,
      });
      bus.publish({ kind: 'mandate_checked', ...common, ok: check.ok, reason: check.reason });
      if (!check.ok) {
        return blocked('preflight', check.reason);
      }
      try {
        await publicClient.simulateContract({
          address: context.principal,
          abi: accountExecutionAbi,
          functionName: 'execute',
          args: [call.target, call.data],
          account: agent,
        });
      } catch (error) {
        return blocked('simulation', describeRevert(error));
      }
    }

    const hash = await walletClient.writeContract({
      address: context.principal,
      abi: accountExecutionAbi,
      functionName: 'execute',
      args: [call.target, call.data],
      ...(enforcementDemo ? { gas: ENFORCEMENT_DEMO_GAS } : {}),
    });
    const explorerUrl = txExplorerUrl(chainId, hash);
    bus.publish({ kind: 'tx_submitted', ...common, hash, ...(explorerUrl ? { explorerUrl } : {}) });

    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    bus.publish({
      kind: 'tx_confirmed',
      runId: context.runId,
      chainId,
      hash,
      blockNumber: receipt.blockNumber.toString(),
      status: receipt.status,
      ...(explorerUrl ? { explorerUrl } : {}),
    });
    if (receipt.status === 'reverted') {
      return blocked('onchain', await this.explainRevert(call, context.principal, receipt.blockNumber), hash);
    }
    return { status: 'executed', hash, blockNumber: receipt.blockNumber.toString(), explorerUrl };
  }

  /** Replays a reverted call with eth_call on the parent block to recover the revert reason. */
  private async explainRevert(call: PreparedCall, principal: Address, blockNumber: bigint): Promise<string> {
    const { agent, publicClient } = this.deps.chain;
    try {
      await publicClient.simulateContract({
        address: principal,
        abi: accountExecutionAbi,
        functionName: 'execute',
        args: [call.target, call.data],
        account: agent,
        blockNumber: blockNumber - 1n,
      });
      return 'REVERTED';
    } catch (error) {
      return describeRevert(error);
    }
  }
}
