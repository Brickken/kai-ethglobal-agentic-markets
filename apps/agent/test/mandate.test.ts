import { addressWord, Check, Direction } from '@kai/shared';
import { describe, expect, it, vi } from 'vitest';
import type { Address } from 'viem';
import { prepareApprove } from '../src/actions/erc20.ts';
import { prepareExactInputSingle } from '../src/actions/uniswapV3.ts';
import type { KaiPublicClient } from '../src/chain/clients.ts';
import { MandateService } from '../src/chain/mandate.ts';

const tokenIn: Address = '0x0000000000000000000000000000000000000001';
const tokenOut = '0x0000000000000000000000000000000000000002';
const router = '0x0000000000000000000000000000000000000003';
const principal = '0x0000000000000000000000000000000000000004';
const agent = '0x0000000000000000000000000000000000000005';
const registry = '0x0000000000000000000000000000000000000006';
const requiredLimits = [{ asset: tokenIn, direction: Direction.OUTFLOW }];

function makeMandate(limits: Array<{ asset: Address; direction: 0 | 1 }>, constraints: ReadonlyArray<unknown> = []) {
  const readContract = vi.fn(async ({ functionName }: { functionName: string }) => {
    if (functionName === 'getLimits') return limits;
    if (functionName === 'getConstraints') return constraints;
    if (functionName === 'canExecute') return [true, 0] as const;
    throw new Error(`Unexpected method: ${functionName}`);
  });
  const publicClient = { readContract } as unknown as KaiPublicClient;
  return { mandate: new MandateService(publicClient, registry), readContract };
}

const swap = prepareExactInputSingle({
  router,
  tokenIn,
  tokenOut,
  recipient: principal,
  fee: 3000,
  amountIn: 100n,
  amountOutMinimum: 1n,
});
const fixedSwapWords = swap.requiredAddresses!.map(({ index, address }) => ({
  index,
  check: Check.EQUALS,
  value: addressWord(address),
}));

describe('mandate execution coverage', () => {
  it.each([false, true])('rejects a swap with no input outflow cap (enforcement demo %s)', async (enforcementDemo) => {
    const { mandate, readContract } = makeMandate([{ asset: tokenOut, direction: Direction.INFLOW }], fixedSwapWords);
    const result = await mandate.canExecute({ ...swap, principal, agent, enforcementDemo });
    expect(result).toMatchObject({ ok: false, reason: 'NO_LIMIT' });
    expect(readContract).toHaveBeenCalledTimes(1);
  });

  it('requires equality constraints for both swap tokens and recipient', async () => {
    const limited = makeMandate(requiredLimits, fixedSwapWords.slice(0, -1));
    expect(await limited.mandate.canExecute({ ...swap, principal, agent })).toMatchObject({
      ok: false,
      reason: 'CONSTRAINT_FAILED',
    });
    const allowed = makeMandate(requiredLimits, fixedSwapWords);
    expect(await allowed.mandate.canExecute({ ...swap, principal, agent })).toMatchObject({ ok: true, reason: 'OK' });
  });

  it('rejects an approval with an unconstrained spender', async () => {
    const { mandate } = makeMandate([]);
    const call = prepareApprove({ token: tokenIn, spender: router, amount: 100n });
    expect(await mandate.canExecute({ ...call, principal, agent })).toMatchObject({
      ok: false,
      reason: 'CONSTRAINT_FAILED',
    });
  });
});
