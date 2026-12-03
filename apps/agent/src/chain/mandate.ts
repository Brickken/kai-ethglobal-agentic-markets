import { getContract, zeroAddress, type Address, type Hex } from 'viem';
import {
  actionLabel,
  agentMandateAbi,
  checks,
  Direction,
  directions,
  mandateReasonFromIndex,
  selectorOf,
  type MandateReason,
} from '@kai/shared';
import type { KaiPublicClient } from './clients.ts';

export interface Flow {
  asset: Address;
  direction: keyof typeof Direction;
  amount: bigint;
}

export interface MandateKey {
  agent: Address;
  principal: Address;
  target: Address;
}

export interface MandateLimitView {
  asset: Address;
  direction: (typeof directions)[number];
  maxTransactionValue: bigint;
  maxCumulativeValue: bigint;
  cumulativeUsed: bigint;
  capacity: bigint;
  available: bigint;
  refillAmount: bigint;
  refillPeriod: number;
}

export interface MandateView {
  exists: boolean;
  agent: Address;
  principal: Address;
  target: Address;
  validFrom: number;
  validUntil: number;
  revoked: boolean;
  agentFrozen: boolean;
  principalFrozen: boolean;
  actions: Array<{
    action: Hex;
    selector: Hex;
    constraints: Array<{ index: number; check: (typeof checks)[number]; value: Hex }>;
  }>;
  limits: MandateLimitView[];
}

/** Reads ERC-8226 mandates from the RAMS registry. */
export class MandateService {
  private readonly contract;

  constructor(
    publicClient: KaiPublicClient,
    readonly registry: Address,
  ) {
    this.contract = getContract({ address: registry, abi: agentMandateAbi, client: publicClient });
  }

  async getMandate(key: MandateKey): Promise<MandateView> {
    const args = [key.agent, key.principal, key.target] as const;
    const [mandate, actions, limits, agentFrozen, principalFrozen] = await Promise.all([
      this.contract.read.getMandate(args),
      this.contract.read.getActions(args),
      this.contract.read.getLimits(args),
      this.contract.read.isAgentFrozen([key.agent]),
      this.contract.read.isPrincipalFrozen([key.principal]),
    ]);
    const constraints = await Promise.all(
      actions.map((action) => this.contract.read.getConstraints([key.agent, key.principal, key.target, action])),
    );
    return {
      exists: mandate.agent !== zeroAddress,
      agent: key.agent,
      principal: key.principal,
      target: key.target,
      validFrom: Number(mandate.validFrom),
      validUntil: Number(mandate.validUntil),
      revoked: mandate.revoked,
      agentFrozen,
      principalFrozen,
      actions: actions.map((action, i) => ({
        action,
        selector: selectorOf(action),
        constraints: (constraints[i] ?? []).map((constraint) => ({
          index: constraint.index,
          check: checks[constraint.check] ?? 'EQUALS',
          value: constraint.value,
        })),
      })),
      limits: limits.map((limit) => ({
        asset: limit.asset,
        direction: directions[limit.direction] ?? 'OUTFLOW',
        maxTransactionValue: limit.maxTransactionValue,
        maxCumulativeValue: limit.maxCumulativeValue,
        cumulativeUsed: limit.cumulativeUsed,
        capacity: limit.capacity,
        available: limit.available,
        refillAmount: limit.refillAmount,
        refillPeriod: Number(limit.refillPeriod),
      })),
    };
  }

  /**
   * Preflight check, as the executor does before forwarding. Flows on assets the mandate does not limit are dropped:
   * the executor only measures assets that have a limit, and the registry fails any flow without one (NO_LIMIT).
   */
  async canExecute(
    key: MandateKey & { data: Hex; flows: Flow[] },
  ): Promise<{ ok: boolean; reason: MandateReason; action: Hex }> {
    const action = actionLabel(selectorOf(key.data));
    const limits = await this.contract.read.getLimits([key.agent, key.principal, key.target]);
    const limited = new Set(limits.map((limit) => `${limit.asset.toLowerCase()}:${limit.direction}`));
    const flows = key.flows
      .map((flow) => ({ asset: flow.asset, direction: Direction[flow.direction], amount: flow.amount }))
      .filter((flow) => limited.has(`${flow.asset.toLowerCase()}:${flow.direction}`));
    const [ok, reason] = await this.contract.read.canExecute([
      key.agent,
      key.principal,
      key.target,
      action,
      key.data,
      flows,
    ]);
    return { ok, reason: mandateReasonFromIndex(reason), action };
  }
}
