import { describe, expect, it, vi } from 'vitest';
import { decodeFunctionData, erc20Abi, getAddress, maxUint256, parseUnits, type Address, type Hex } from 'viem';
import { NO_MANDATE_EXPIRY } from '@kai/shared';
import type { TreasuryTransferConfig } from '../src/agent/skills/treasuryTransfer.ts';
import { createKaiTools } from '../src/agent/tools.ts';
import type { ExecutionService } from '../src/chain/execution.ts';
import type { MandateService, MandateView } from '../src/chain/mandate.ts';
import type { TokenService } from '../src/chain/tokens.ts';
import { EventBus } from '../src/events/bus.ts';

const AGENT = getAddress('0x00000000000000000000000000000000000000a1');
const PRINCIPAL = getAddress('0x00000000000000000000000000000000000000b2');
const ROUTER = getAddress('0x00000000000000000000000000000000000000c3');
const USDC = getAddress('0x1111111111111111111111111111111111111111');
const TBILL = getAddress('0x2222222222222222222222222222222222222222');
const TREASURY = getAddress('0x000000000000000000000000000000000000dEaD');

function makeTools(view?: MandateView, treasuryTransfer?: TreasuryTransferConfig) {
  const execute = vi.fn<ExecutionService['execute']>(async () => ({
    status: 'executed' as const,
    hash: `0x${'11'.repeat(32)}` as Hex,
    blockNumber: '1',
    explorerUrl: undefined,
  }));
  const balanceOf = vi.fn(async () => 10_000_000n);
  const tokens = {
    balanceOf,
    format: async () => '10 kUSDC',
    known: { kUSDC: USDC, kTBILL: TBILL },
    resolve: (input: string): Address => {
      if (input.toLowerCase() === 'kusdc') return USDC;
      if (input.toLowerCase() === 'ktbill') return TBILL;
      return getAddress(input.toLowerCase());
    },
    info: async () => ({ symbol: 'kUSDC', decimals: 6 }),
    toBaseUnits: async (_token: Address, amount: string) => parseUnits(amount, 6),
  } as unknown as TokenService;

  const tools = createKaiTools(
    {
      chainId: 31337,
      agent: AGENT,
      principal: PRINCIPAL,
      executor: PRINCIPAL,
      mandate: {
        getMandate: async () => {
          if (!view) throw new Error('Missing mandate fixture.');
          return view;
        },
      } as unknown as MandateService,
      execution: { execute } as unknown as ExecutionService,
      tokens,
      bus: new EventBus(),
      uniswapV3SwapRouter: ROUTER,
      treasuryTransfer,
    },
    'tools-test',
  );
  const byName = (name: string) => {
    const tool = tools.find((item) => item.name === name);
    if (!tool) throw new Error(`Missing tool ${name}`);
    return tool;
  };
  return { byName, execute, tools, balanceOf };
}

describe('createKaiTools validation', () => {
  it('limits Treasury Transfer to the configured token, treasury and three existing tools', async () => {
    const { byName, tools, execute, balanceOf } = makeTools(undefined, { token: USDC, recipient: TREASURY });
    expect(tools.map((tool) => tool.name)).toEqual(['get_mandate', 'get_balances', 'transfer_token']);

    await byName('get_balances').run({});
    expect(balanceOf).toHaveBeenCalledExactlyOnceWith(USDC, PRINCIPAL);
    expect(await byName('get_mandate').run({ target: 'kTBILL' })).toContain('only supports the configured demo token');

    const transfer = byName('transfer_token');
    expect(await transfer.run({ token: 'kTBILL', to: TREASURY, amount: '1' })).toContain('configured demo token');
    expect(await transfer.run({ token: 'kUSDC', to: ROUTER, amount: '1' })).toContain('configured treasury recipient');
    expect(execute).not.toHaveBeenCalled();

    expect(await transfer.run({ token: 'kUSDC', to: TREASURY.toLowerCase(), amount: '1' })).toContain('"EXECUTED"');
    const [call] = execute.mock.calls[0]!;
    expect(call.target).toBe(USDC);
    expect(decodeFunctionData({ abi: erc20Abi, data: call.data })).toMatchObject({
      functionName: 'transfer',
      args: [TREASURY, 1_000_000n],
    });
  });

  it('formats a perpetual mandate and unlimited caps as null', async () => {
    const { byName } = makeTools({
      exists: true,
      agent: AGENT,
      principal: PRINCIPAL,
      target: USDC,
      validFrom: 1,
      validUntil: NO_MANDATE_EXPIRY,
      revoked: false,
      agentFrozen: false,
      principalFrozen: false,
      actions: [],
      limits: [
        {
          asset: USDC,
          direction: 'OUTFLOW',
          maxTransactionValue: maxUint256,
          maxCumulativeValue: maxUint256,
          cumulativeUsed: 0n,
          capacity: maxUint256,
          available: 0n,
          refillAmount: 0n,
          refillPeriod: 0,
        },
      ],
    });
    const output = await byName('get_mandate').run({ target: USDC });
    expect(typeof output).toBe('string');
    expect(JSON.parse(String(output))).toMatchObject({
      validUntil: null,
      validUntilIso: null,
      limits: [{ maxPerTransaction: null, maxCumulative: null, capacity: null, available: null }],
    });
  });

  it('rejects zero amounts in transfer_token and swap_exact_input while allowing zero in approve_token', async () => {
    const { byName, execute } = makeTools();
    const transfer = byName('transfer_token');
    const swap = byName('swap_exact_input');
    const approve = byName('approve_token');

    expect(() => transfer.parse({ token: 'kUSDC', to: TREASURY, amount: '0' })).toThrow(/greater than zero/i);
    expect(() => transfer.parse({ token: 'kUSDC', to: TREASURY, amount: '0.00' })).toThrow(/greater than zero/i);
    expect(() =>
      swap.parse({ tokenIn: 'kUSDC', tokenOut: 'kTBILL', amountIn: '0', minAmountOut: '0', feeTier: 3000 }),
    ).toThrow(/greater than zero/i);

    const parsedApprove = approve.parse({ token: 'kUSDC', spender: ROUTER, amount: '0' });
    const approveResult = await approve.run(parsedApprove);
    expect(approveResult).toContain('"status":"EXECUTED"');
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('rejects swapping a token into itself in swap_exact_input', async () => {
    const { byName, execute } = makeTools();
    const swap = byName('swap_exact_input');
    const result = await swap.run({
      tokenIn: 'kUSDC',
      tokenOut: USDC.toLowerCase(),
      amountIn: '10',
      minAmountOut: '0',
      feeTier: 3000,
    });
    expect(result).toContain('ERROR: tokenIn and tokenOut must be different tokens.');
    expect(execute).not.toHaveBeenCalled();
  });
});
