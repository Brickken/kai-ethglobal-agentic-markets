import { getContract, zeroAddress, type Address, type Hex } from 'viem';
import {
  actionLabel,
  addressWord,
  Check,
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
    private readonly publicClient: KaiPublicClient,
    readonly registry: Address,
  ) {
    this.contract = getContract({ address: registry, abi: agentMandateAbi, client: publicClient });
  }

  /** Latest on-chain block timestamp in Unix seconds, for evaluating mandate validFrom / validUntil. */
  async getChainTimestamp(): Promise<number> {
    const block = await this.publicClient.getBlock();
    return Number(block.timestamp);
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

  /** Applies mandatory coverage before checking the registry's normal execution rules. */
  async canExecute(
    key: MandateKey & {
      data: Hex;
      flows: Flow[];
      requiredAddresses?: ReadonlyArray<{ index: number; address: Address }> | undefined;
      enforcementDemo?: boolean;
    },
  ): Promise<{ ok: boolean; reason: MandateReason; action: Hex }> {
    const action = actionLabel(selectorOf(key.data));
    const args = [key.agent, key.principal, key.target] as const;
    const limits = await this.contract.read.getLimits(args);
    const limited = new Set(limits.map((limit) => `${limit.asset.toLowerCase()}:${limit.direction}`));
    const flows = key.flows.map((flow) => ({
      asset: flow.asset,
      direction: Direction[flow.direction],
      amount: flow.amount,
    }));
    const covered = (flow: (typeof flows)[number]) => limited.has(`${flow.asset.toLowerCase()}:${flow.direction}`);

    if (flows.some((flow) => flow.direction === Direction.OUTFLOW && flow.amount > 0n && !covered(flow))) {
      return { ok: false, reason: 'NO_LIMIT', action };
    }
    if (key.requiredAddresses?.length) {
      const constraints = await this.contract.read.getConstraints([...args, action]);
      const allConstrained = key.requiredAddresses.every(({ index, address }) =>
        constraints.some(
          (rule) =>
            rule.index === index &&
            rule.check === Check.EQUALS &&
            rule.value.toLowerCase() === addressWord(address).toLowerCase(),
        ),
      );
      if (!allConstrained) {
        return { ok: false, reason: 'CONSTRAINT_FAILED', action };
      }
    }

    if (key.enforcementDemo) {
      return { ok: true, reason: 'OK', action };
    }
    const [ok, reason] = await this.contract.read.canExecute([...args, action, key.data, flows.filter(covered)]);
    return { ok, reason: mandateReasonFromIndex(reason), action };
  }
}
