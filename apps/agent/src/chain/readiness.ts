import { formatUnits, isAddressEqual, maxUint256, parseUnits, toFunctionSelector, type Address } from 'viem';
import {
  actionLabel,
  addressWord,
  NO_MANDATE_EXPIRY,
  standaloneExecutorFactoryAbi,
  supportsEip7702,
  UNLIMITED_CAPACITY,
  type Deployment,
} from '@kai/shared';
import { prepareTransfer } from '../actions/erc20.ts';
import type { ChainContext } from './clients.ts';
import type { HederaMirrorClient, HederaTokenRelationship } from './hederaMirror.ts';
import type { MandateService } from './mandate.ts';
import type { TokenService } from './tokens.ts';

export type ReadinessStatus = 'pass' | 'fail' | 'warn';

export interface ReadinessCheck {
  name: string;
  status: ReadinessStatus;
  detail: string;
}

export interface ScenarioReadinessOptions {
  chain: ChainContext;
  deployment: Deployment;
  mandate: MandateService;
  tokens: TokenService;
  agent: Address;
  principal: Address;
  token: Address;
  treasury: Address;
  authorizedAmount?: string | undefined;
  rejectedAmount?: string | undefined;
  mirrorNode?: Pick<HederaMirrorClient, 'getAccountTokenRelationship'> | undefined;
}

export interface ScenarioReadinessReport {
  ready: boolean;
  chainId: number;
  chainName: string;
  agent: Address;
  principal: Address;
  executor: Address | undefined;
  treasury: Address;
  token:
    | {
        address: Address;
        symbol: string;
        decimals: number;
      }
    | undefined;
  plannedAttempts: {
    authorizedAmount: string;
    rejectedAmount: string;
    combinedRequired?: string | undefined;
  };
  balances: {
    agentFeeBalance?: string | undefined;
    executorTokenBalance?: string | undefined;
    treasuryTokenBalance?: string | undefined;
  };
  mandate?: {
    exists: boolean;
    revoked: boolean;
    agentFrozen: boolean;
    principalFrozen: boolean;
    validUntil: number | null;
    validUntilIso: string | null;
    perTransactionCap: string | null;
    maxCumulative: string | null;
    cumulativeUsed: string;
    remainingCumulative: string | null;
    rateLimitCapacity: string | null;
    rateLimitAvailable: string | null;
  };
  tokenRelationships?: {
    executor?: HederaTokenRelationship | undefined;
    treasury?: HederaTokenRelationship | undefined;
  };
  checks: ReadinessCheck[];
}

const TRANSFER_ACTION = actionLabel(toFunctionSelector('transfer(address,uint256)'));

function formatCap(value: bigint, decimals: number): string | null {
  return value === maxUint256 ? null : formatUnits(value, decimals);
}

/**
 * Verifies every precondition for Kai's two-transfer RAMS enforcement demo (an authorized transfer followed by an
 * over-cap transfer that reverts on-chain exclusively with OVER_TX_CAP). Read-only: submits no transactions.
 */
export async function checkTreasuryScenario(options: ScenarioReadinessOptions): Promise<ScenarioReadinessReport> {
  const { chain, deployment, mandate, tokens, agent, principal, token, treasury } = options;
  const authorizedAmount = options.authorizedAmount ?? '100';
  const rejectedAmount = options.rejectedAmount ?? '1500';
  const checks: ReadinessCheck[] = [];

  const report: ScenarioReadinessReport = {
    ready: false,
    chainId: chain.chainId,
    chainName: chain.chain.name,
    agent,
    principal,
    executor: undefined,
    treasury,
    token: undefined,
    plannedAttempts: { authorizedAmount, rejectedAmount },
    balances: {},
    checks,
  };

  // 1. Network check
  try {
    const rpcChainId = await chain.publicClient.getChainId();
    if (rpcChainId === chain.chainId) {
      checks.push({ name: 'network', status: 'pass', detail: `RPC chainId ${rpcChainId} (${chain.chain.name})` });
    } else {
      checks.push({
        name: 'network',
        status: 'fail',
        detail: `RPC chainId ${rpcChainId} does not match configured KAI_CHAIN_ID ${chain.chainId}`,
      });
    }
  } catch (error) {
    checks.push({
      name: 'network',
      status: 'fail',
      detail: `Failed to read RPC chainId: ${error instanceof Error ? error.message : String(error)}`,
    });
  }

  // 2. Executor resolution and identity check
  let executor: Address | undefined;
  try {
    executor = supportsEip7702(chain.chainId)
      ? principal
      : await chain.publicClient.readContract({
          address: deployment.standaloneExecutorFactory,
          abi: standaloneExecutorFactoryAbi,
          functionName: 'executorOf',
          args: [principal],
        });
    report.executor = executor;
    await chain.checkExecutionAccount?.({ principal, executor });
    checks.push({ name: 'executor_account', status: 'pass', detail: `Verified executor ${executor}` });
  } catch (error) {
    checks.push({
      name: 'executor_account',
      status: 'fail',
      detail: `Executor check failed: ${error instanceof Error ? error.message : String(error)}`,
    });
  }

  // 3. Agent fee balance
  try {
    const nativeBalance = await chain.publicClient.getBalance({ address: agent });
    const formatted = `${formatUnits(nativeBalance, chain.chain.nativeCurrency.decimals)} ${chain.chain.nativeCurrency.symbol}`;
    report.balances.agentFeeBalance = formatted;
    checks.push({
      name: 'agent_fee_balance',
      status: nativeBalance > 0n ? 'pass' : 'fail',
      detail:
        nativeBalance > 0n ? `Agent has ${formatted} for gas` : `Agent has 0 ${chain.chain.nativeCurrency.symbol}`,
    });
  } catch (error) {
    checks.push({
      name: 'agent_fee_balance',
      status: 'fail',
      detail: `Failed to read agent native balance: ${error instanceof Error ? error.message : String(error)}`,
    });
  }

  // 4. Token metadata (read actual decimals from chain)
  let tokenInfo: { address: Address; symbol: string; decimals: number } | undefined;
  try {
    tokenInfo = await tokens.info(token);
    report.token = tokenInfo;
    checks.push({
      name: 'token_metadata',
      status: 'pass',
      detail: `${tokenInfo.symbol} (${tokenInfo.address}), decimals=${tokenInfo.decimals}`,
    });
  } catch (error) {
    checks.push({
      name: 'token_metadata',
      status: 'fail',
      detail: `Failed to read token symbol/decimals: ${error instanceof Error ? error.message : String(error)}`,
    });
    report.ready = false;
    return report;
  }

  const authorizedBase = parseUnits(authorizedAmount, tokenInfo.decimals);
  const rejectedBase = parseUnits(rejectedAmount, tokenInfo.decimals);
  const combinedBase = authorizedBase + rejectedBase;
  report.plannedAttempts.combinedRequired = `${formatUnits(combinedBase, tokenInfo.decimals)} ${tokenInfo.symbol}`;

  // 5. HTS token relationships via Mirror Node (when on Hedera)
  if (options.mirrorNode && executor) {
    const [execRel, treasuryRel] = await Promise.all([
      options.mirrorNode.getAccountTokenRelationship(executor, token),
      options.mirrorNode.getAccountTokenRelationship(treasury, token),
    ]);
    report.tokenRelationships = { executor: execRel, treasury: treasuryRel };

    const evaluateRelationship = (label: string, rel: HederaTokenRelationship | undefined) => {
      if (!rel) {
        checks.push({
          name: `${label}_token_relationship`,
          status: 'warn',
          detail: `Mirror Node did not return HTS relationship data for ${label}`,
        });
        return;
      }
      if (!rel.accountExists) {
        checks.push({
          name: `${label}_token_relationship`,
          status: 'fail',
          detail: `${label} account does not exist on Hedera Mirror Node`,
        });
        return;
      }
      if (!rel.associated) {
        checks.push({
          name: `${label}_token_relationship`,
          status: 'fail',
          detail: `${label} (${rel.accountId}) is NOT associated with HTS token ${rel.tokenId}`,
        });
        return;
      }
      if (rel.freezeStatus === 'FROZEN') {
        checks.push({
          name: `${label}_token_relationship`,
          status: 'fail',
          detail: `${label} (${rel.accountId}) is FROZEN for HTS token ${rel.tokenId}`,
        });
        return;
      }
      if (rel.kycStatus === 'REVOKED') {
        checks.push({
          name: `${label}_token_relationship`,
          status: 'fail',
          detail: `${label} (${rel.accountId}) lacks KYC grant for HTS token ${rel.tokenId}`,
        });
        return;
      }
      checks.push({
        name: `${label}_token_relationship`,
        status: 'pass',
        detail: `${label} (${rel.accountId}) associated with ${rel.tokenId} (freeze=${rel.freezeStatus ?? 'N/A'}, kyc=${rel.kycStatus ?? 'N/A'})`,
      });
    };

    evaluateRelationship('executor', execRel);
    evaluateRelationship('treasury', treasuryRel);
  }

  // 6. Executor and treasury token balances
  if (executor) {
    try {
      const [execBalance, treasuryBalance] = await Promise.all([
        tokens.balanceOf(token, executor),
        tokens.balanceOf(token, treasury),
      ]);
      report.balances.executorTokenBalance = `${formatUnits(execBalance, tokenInfo.decimals)} ${tokenInfo.symbol}`;
      report.balances.treasuryTokenBalance = `${formatUnits(treasuryBalance, tokenInfo.decimals)} ${tokenInfo.symbol}`;
      if (execBalance >= combinedBase) {
        checks.push({
          name: 'executor_token_balance',
          status: 'pass',
          detail: `Executor holds ${report.balances.executorTokenBalance} (>= ${report.plannedAttempts.combinedRequired} needed for both attempts)`,
        });
      } else {
        checks.push({
          name: 'executor_token_balance',
          status: 'fail',
          detail: `Executor holds ${report.balances.executorTokenBalance}, below ${report.plannedAttempts.combinedRequired} required so attempt 2 does not fail for insufficient funds`,
        });
      }
    } catch (error) {
      checks.push({
        name: 'executor_token_balance',
        status: 'fail',
        detail: `Failed to read token balances: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }

  // 7. Mandate rules, expiry, cap, cumulative allowance, and rule isolation
  try {
    const [view, block] = await Promise.all([
      mandate.getMandate({ agent, principal, target: token }),
      chain.publicClient.getBlock(),
    ]);
    const now = Number(block.timestamp);
    const outflow = view.limits.find((limit) => limit.direction === 'OUTFLOW' && isAddressEqual(limit.asset, token));
    const validUntil = view.validUntil === NO_MANDATE_EXPIRY ? null : view.validUntil;
    const validUntilIso = validUntil === null ? null : new Date(validUntil * 1000).toISOString();

    if (outflow) {
      const remainingCumulative =
        outflow.maxCumulativeValue === maxUint256
          ? null
          : outflow.maxCumulativeValue > outflow.cumulativeUsed
            ? outflow.maxCumulativeValue - outflow.cumulativeUsed
            : 0n;
      const unlimitedRate = outflow.capacity === UNLIMITED_CAPACITY;
      report.mandate = {
        exists: view.exists,
        revoked: view.revoked,
        agentFrozen: view.agentFrozen,
        principalFrozen: view.principalFrozen,
        validUntil,
        validUntilIso,
        perTransactionCap: formatCap(outflow.maxTransactionValue, tokenInfo.decimals),
        maxCumulative: formatCap(outflow.maxCumulativeValue, tokenInfo.decimals),
        cumulativeUsed: formatUnits(outflow.cumulativeUsed, tokenInfo.decimals),
        remainingCumulative: remainingCumulative === null ? null : formatUnits(remainingCumulative, tokenInfo.decimals),
        rateLimitCapacity: unlimitedRate ? null : formatUnits(outflow.capacity, tokenInfo.decimals),
        rateLimitAvailable: unlimitedRate ? null : formatUnits(outflow.available, tokenInfo.decimals),
      };
    }

    const active =
      view.exists &&
      !view.revoked &&
      !view.agentFrozen &&
      !view.principalFrozen &&
      now >= view.validFrom &&
      now <= view.validUntil;
    checks.push({
      name: 'mandate_active',
      status: active ? 'pass' : 'fail',
      detail: active
        ? `Active until ${validUntilIso ?? 'perpetual'} (${validUntil === null ? 'no expiry' : `${validUntil - now}s remaining`})`
        : `Mandate inactive (exists=${view.exists}, revoked=${view.revoked}, agentFrozen=${view.agentFrozen}, principalFrozen=${view.principalFrozen}, now=${now}, validFrom=${view.validFrom}, validUntil=${view.validUntil})`,
    });

    const transferAction = view.actions.find((item) => item.action.toLowerCase() === TRANSFER_ACTION.toLowerCase());
    const treasuryConstrained = Boolean(
      transferAction?.constraints.some(
        (rule) =>
          rule.index === 0 &&
          rule.check === 'EQUALS' &&
          rule.value.toLowerCase() === addressWord(treasury).toLowerCase(),
      ),
    );
    checks.push({
      name: 'treasury_constraint',
      status: treasuryConstrained ? 'pass' : 'fail',
      detail: treasuryConstrained
        ? `transfer(address,uint256) constrains recipient word 0 EQUALS ${treasury}`
        : `Mandate does not constrain transfer word 0 EQUALS ${treasury}`,
    });

    if (!outflow) {
      checks.push({ name: 'outflow_limit', status: 'fail', detail: `No OUTFLOW limit configured for ${token}` });
    } else {
      const cap = outflow.maxTransactionValue;
      const capIsolatesAttempts = cap !== maxUint256 && authorizedBase <= cap && rejectedBase > cap;
      checks.push({
        name: 'per_transaction_cap',
        status: capIsolatesAttempts ? 'pass' : 'fail',
        detail: capIsolatesAttempts
          ? `Per-tx cap is ${formatUnits(cap, tokenInfo.decimals)} ${tokenInfo.symbol} (${authorizedAmount} <= cap < ${rejectedAmount})`
          : `Per-tx cap (${cap === maxUint256 ? 'unlimited' : formatUnits(cap, tokenInfo.decimals)}) does not separate ${authorizedAmount} (allowed) from ${rejectedAmount} (rejected)`,
      });

      const remainingCumulative =
        outflow.maxCumulativeValue === maxUint256
          ? null
          : outflow.maxCumulativeValue > outflow.cumulativeUsed
            ? outflow.maxCumulativeValue - outflow.cumulativeUsed
            : 0n;
      const cumulativeOk = remainingCumulative === null || remainingCumulative >= combinedBase;
      checks.push({
        name: 'remaining_cumulative_allowance',
        status: cumulativeOk ? 'pass' : 'fail',
        detail: cumulativeOk
          ? `Remaining cumulative allowance is ${remainingCumulative === null ? 'unlimited' : `${formatUnits(remainingCumulative, tokenInfo.decimals)} ${tokenInfo.symbol}`} (>= ${report.plannedAttempts.combinedRequired})`
          : `Remaining cumulative allowance ${formatUnits(remainingCumulative, tokenInfo.decimals)} ${tokenInfo.symbol} is below ${report.plannedAttempts.combinedRequired}`,
      });

      if (outflow.capacity !== UNLIMITED_CAPACITY) {
        const rateOk = outflow.available >= combinedBase;
        checks.push({
          name: 'rate_limit_allowance',
          status: rateOk ? 'pass' : 'fail',
          detail: rateOk
            ? `Rate limit bucket has ${formatUnits(outflow.available, tokenInfo.decimals)} ${tokenInfo.symbol} available (>= ${report.plannedAttempts.combinedRequired})`
            : `Rate limit bucket has ${formatUnits(outflow.available, tokenInfo.decimals)} ${tokenInfo.symbol} available, below ${report.plannedAttempts.combinedRequired} (attempt 2 could hit RATE_LIMITED)`,
        });
      }

      const authCall = prepareTransfer({ token, to: treasury, amount: authorizedBase });
      const rejCall = prepareTransfer({ token, to: treasury, amount: rejectedBase });
      const [authCheck, rejCheck] = await Promise.all([
        mandate.canExecute({
          agent,
          principal,
          target: token,
          data: authCall.data,
          flows: authCall.flows,
        }),
        mandate.canExecute({
          agent,
          principal,
          target: token,
          data: rejCall.data,
          flows: rejCall.flows,
        }),
      ]);
      checks.push({
        name: 'can_execute_authorized',
        status: authCheck.ok && authCheck.reason === 'OK' ? 'pass' : 'fail',
        detail: `canExecute(${authorizedAmount} ${tokenInfo.symbol}) => ok=${authCheck.ok}, reason=${authCheck.reason}`,
      });
      checks.push({
        name: 'can_execute_over_cap',
        status: !rejCheck.ok && rejCheck.reason === 'OVER_TX_CAP' ? 'pass' : 'fail',
        detail: `canExecute(${rejectedAmount} ${tokenInfo.symbol}) => ok=${rejCheck.ok}, reason=${rejCheck.reason}`,
      });
    }
  } catch (error) {
    checks.push({
      name: 'mandate_read',
      status: 'fail',
      detail: `Failed to inspect mandate: ${error instanceof Error ? error.message : String(error)}`,
    });
  }

  report.ready = checks.every((check) => check.status !== 'fail');
  return report;
}
