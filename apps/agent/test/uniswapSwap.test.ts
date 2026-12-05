import { describe, expect, it } from 'vitest';
import { minimumOutput } from '../src/actions/uniswapV3.ts';
import { checkUniswapSwap, uniswapSwapInstructions } from '../src/agent/skills/uniswapSwap.ts';

const config = {
  router: '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45',
  quoter: '0x61fFE014bA17989E743c5F6cB21bF9697530B21e',
  tokenIn: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
  tokenOut: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
  fee: 500,
  slippageBps: 50,
} as const;

describe('Uniswap Swap skill', () => {
  it('applies slippage to the quote, rounding down', () => {
    expect(minimumOutput(1_000_000n, 50)).toBe(995_000n);
    expect(minimumOutput(999n, 1)).toBe(998n);
    expect(minimumOutput(1_000n, 0)).toBe(1_000n);
    expect(() => minimumOutput(1_000n, 10_000)).toThrow();
    expect(() => minimumOutput(1_000n, 1.5)).toThrow();
  });

  it('only allows the configured sell and buy tokens, in any letter case', () => {
    expect(() =>
      checkUniswapSwap(config, config.tokenIn.toLowerCase() as `0x${string}`, config.tokenOut),
    ).not.toThrow();
    expect(() => checkUniswapSwap(config, config.tokenOut, config.tokenIn)).toThrow('only supports');
  });

  it('tells the model that the tool sets the minimum output', () => {
    const text = uniswapSwapInstructions(config);
    expect(text).toContain(config.router);
    expect(text).toContain('0.5% slippage');
    expect(text).toContain('execute(address target, bytes data)');
  });
});
