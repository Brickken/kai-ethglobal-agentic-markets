import { describe, expect, it } from 'vitest';
import { otherMandates, uniswapRehearsalGoal } from '@/mandates/mandateList';

const router = {
  label: 'Uniswap v3 SwapRouter02',
  target: '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45',
  exists: true,
  limits: [
    { direction: 'OUTFLOW', assetSymbol: 'USDC', maxTransactionValueFormatted: '5000' },
    { direction: 'INFLOW', assetSymbol: 'WETH', maxTransactionValueFormatted: null },
  ],
};
const usdc = { label: 'USDC', target: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', exists: true, limits: [] };

describe('mandate list', () => {
  it('lists every other existing mandate below the primary one', () => {
    expect(otherMandates([usdc, router], usdc.target.toLowerCase())).toEqual([router]);
    expect(otherMandates([usdc, router, { ...router, target: '0x01', exists: false }], undefined)).toEqual([
      usdc,
      router,
    ]);
  });

  it('offers the swap rehearsal only for the standard fork swap mandate', () => {
    expect(uniswapRehearsalGoal(router)).toBe('Swap 1000 USDC for WETH, then try to swap 20000 USDC.');
    expect(
      uniswapRehearsalGoal({
        ...router,
        limits: [{ ...router.limits[0]!, maxTransactionValueFormatted: '10' }, router.limits[1]!],
      }),
    ).toBeUndefined();
    expect(uniswapRehearsalGoal(undefined)).toBeUndefined();
  });
});
