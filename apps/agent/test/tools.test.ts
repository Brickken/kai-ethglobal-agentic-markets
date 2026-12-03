import { describe, expect, it, vi } from 'vitest';
import { getAddress, parseUnits, type Address, type Hex } from 'viem';
import { createKaiTools } from '../src/agent/tools.ts';
import type { ExecutionService } from '../src/chain/execution.ts';
import type { MandateService } from '../src/chain/mandate.ts';
import type { TokenService } from '../src/chain/tokens.ts';
import { EventBus } from '../src/events/bus.ts';

const AGENT = getAddress('0x00000000000000000000000000000000000000a1');
const PRINCIPAL = getAddress('0x00000000000000000000000000000000000000b2');
const ROUTER = getAddress('0x00000000000000000000000000000000000000c3');
const USDC = getAddress('0x1111111111111111111111111111111111111111');
const TBILL = getAddress('0x2222222222222222222222222222222222222222');
const TREASURY = getAddress('0x000000000000000000000000000000000000dEaD');

function makeTools() {
  const execute = vi.fn(async () => ({
    status: 'executed' as const,
    hash: `0x${'11'.repeat(32)}` as Hex,
    blockNumber: '1',
    explorerUrl: undefined,
  }));
  const tokens = {
    known: { kUSDC: USDC, kTBILL: TBILL },
    resolve: (input: string): Address => {
      if (input.toLowerCase() === 'kusdc') return USDC;
      if (input.toLowerCase() === 'ktbill') return TBILL;
      return getAddress(input.toLowerCase());
    },
    toBaseUnits: async (_token: Address, amount: string) => parseUnits(amount, 6),
  } as unknown as TokenService;

  const tools = createKaiTools(
    {
      chainId: 31337,
      agent: AGENT,
      principal: PRINCIPAL,
      executor: PRINCIPAL,
      mandate: {} as MandateService,
      execution: { execute } as unknown as ExecutionService,
      tokens,
      bus: new EventBus(),
      uniswapV3SwapRouter: ROUTER,
    },
    'tools-test',
  );
  const byName = (name: string) => {
    const tool = tools.find((item) => item.name === name);
    if (!tool) throw new Error(`Missing tool ${name}`);
    return tool;
  };
  return { byName, execute };
}

describe('createKaiTools validation', () => {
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
