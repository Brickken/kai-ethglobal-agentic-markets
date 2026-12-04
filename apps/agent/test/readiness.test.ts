import { describe, expect, it, vi } from 'vitest';
import { getAddress, parseUnits, toFunctionSelector, type Address } from 'viem';
import { hederaTestnet } from 'viem/chains';
import { actionLabel, addressWord, UNLIMITED_CAPACITY, type Deployment } from '@kai/shared';
import type { ChainContext } from '../src/chain/clients.ts';
import type { HederaTokenRelationship } from '../src/chain/hederaMirror.ts';
import type { MandateService, MandateView } from '../src/chain/mandate.ts';
import { checkTreasuryScenario } from '../src/chain/readiness.ts';
import type { TokenService } from '../src/chain/tokens.ts';

const AGENT = getAddress('0x00000000000000000000000000000000000000a1');
const PRINCIPAL = getAddress('0x00000000000000000000000000000000000000b2');
const EXECUTOR = getAddress('0x00000000000000000000000000000000000000c3');
const TREASURY = getAddress('0x000000000000000000000000000000000000dEaD');
const TOKEN = getAddress('0x000000000000000000000000000000000006f89a');

const deployment: Deployment = {
  chainId: 296,
  deployer: AGENT,
  complianceProvider: AGENT,
  agentMandate: AGENT,
  agentExecutor: AGENT,
  standaloneExecutorFactory: AGENT,
  deployedAtBlock: 1,
  tokens: {},
};

const transferAction = actionLabel(toFunctionSelector('transfer(address,uint256)'));

function makeScenario(overrides?: {
  executorTokenBalance?: bigint;
  cumulativeUsed?: bigint;
  maxCumulative?: bigint;
  rateCapacity?: bigint;
  rateAvailable?: bigint;
  treasuryAssociated?: boolean;
  agentFeeBalance?: bigint;
}) {
  const decimals = 8;
  const chain = {
    chainId: 296,
    chain: hederaTestnet,
    publicClient: {
      getChainId: vi.fn(async () => 296),
      readContract: vi.fn(async () => EXECUTOR),
      getBalance: vi.fn(async () => overrides?.agentFeeBalance ?? parseUnits('10', 18)),
      getBlock: vi.fn(async () => ({ timestamp: 1_700_000_000n })),
    },
    checkExecutionAccount: vi.fn(async () => {}),
  } as unknown as ChainContext;

  const view: MandateView = {
    exists: true,
    agent: AGENT,
    principal: PRINCIPAL,
    target: TOKEN,
    validFrom: 0,
    validUntil: 1_700_600_000,
    revoked: false,
    agentFrozen: false,
    principalFrozen: false,
    actions: [
      {
        action: transferAction,
        selector: '0xa9059cbb',
        constraints: [{ index: 0, check: 'EQUALS', value: addressWord(TREASURY) }],
      },
    ],
    limits: [
      {
        asset: TOKEN,
        direction: 'OUTFLOW',
        maxTransactionValue: parseUnits('1000', decimals),
        maxCumulativeValue: overrides?.maxCumulative ?? parseUnits('5000', decimals),
        cumulativeUsed: overrides?.cumulativeUsed ?? 0n,
        capacity: overrides?.rateCapacity ?? UNLIMITED_CAPACITY,
        available: overrides?.rateAvailable ?? 0n,
        refillAmount: 0n,
        refillPeriod: 0,
      },
    ],
  };

  const mandate = {
    getMandate: vi.fn(async () => view),
    canExecute: vi.fn(async ({ flows }: { flows: Array<{ amount: bigint }> }) => {
      const amount = flows[0]?.amount ?? 0n;
      if (amount > view.limits[0]!.maxTransactionValue) {
        return { ok: false, reason: 'OVER_TX_CAP' as const, action: transferAction };
      }
      return { ok: true, reason: 'OK' as const, action: transferAction };
    }),
  } as unknown as MandateService;

  const tokens = {
    info: vi.fn(async () => ({ address: TOKEN, symbol: 'hDEMO', decimals })),
    balanceOf: vi.fn(async (_token: Address, owner: Address) =>
      owner === EXECUTOR ? (overrides?.executorTokenBalance ?? parseUnits('2000', decimals)) : 0n,
    ),
  } as unknown as TokenService;

  const mirrorNode = {
    getAccountTokenRelationship: vi.fn(async (addr: Address): Promise<HederaTokenRelationship> => ({
      accountId: addr === EXECUTOR ? '0.0.5001' : '0.0.5002',
      tokenId: '0.0.456858',
      accountExists: true,
      associated: addr === TREASURY ? (overrides?.treasuryAssociated ?? true) : true,
      freezeStatus: 'UNFROZEN',
      kycStatus: 'NOT_APPLICABLE',
    })),
  };

  return checkTreasuryScenario({
    chain,
    deployment,
    mandate,
    tokens,
    agent: AGENT,
    principal: PRINCIPAL,
    token: TOKEN,
    treasury: TREASURY,
    authorizedAmount: '100',
    rejectedAmount: '1500',
    mirrorNode,
  });
}

describe('checkTreasuryScenario', () => {
  it('passes when Hedera Testnet executor, HTS relationships, balances and mandate isolate OVER_TX_CAP', async () => {
    const report = await makeScenario();
    expect(report.ready).toBe(true);
    expect(report.token).toMatchObject({ symbol: 'hDEMO', decimals: 8 });
    expect(report.mandate).toMatchObject({
      perTransactionCap: '1000',
      maxCumulative: '5000',
      remainingCumulative: '5000',
    });
    expect(report.checks.every((check) => check.status === 'pass')).toBe(true);
  });

  it('fails when executor balance cannot cover both attempts combined (100 + 1500)', async () => {
    const report = await makeScenario({ executorTokenBalance: parseUnits('1200', 8) });
    expect(report.ready).toBe(false);
    expect(report.checks.find((c) => c.name === 'executor_token_balance')).toMatchObject({ status: 'fail' });
  });

  it('fails when treasury is not associated with the HTS token', async () => {
    const report = await makeScenario({ treasuryAssociated: false });
    expect(report.ready).toBe(false);
    expect(report.checks.find((c) => c.name === 'treasury_token_relationship')).toMatchObject({ status: 'fail' });
  });

  it('fails when remaining cumulative allowance or rate limit would block before or alongside OVER_TX_CAP', async () => {
    const lowCumulative = await makeScenario({ cumulativeUsed: parseUnits('4000', 8) });
    expect(lowCumulative.ready).toBe(false);
    expect(lowCumulative.checks.find((c) => c.name === 'remaining_cumulative_allowance')).toMatchObject({
      status: 'fail',
    });

    const lowRate = await makeScenario({
      rateCapacity: parseUnits('500', 8),
      rateAvailable: parseUnits('500', 8),
    });
    expect(lowRate.ready).toBe(false);
    expect(lowRate.checks.find((c) => c.name === 'rate_limit_allowance')).toMatchObject({ status: 'fail' });
  });
});
