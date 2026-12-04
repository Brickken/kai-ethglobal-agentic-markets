import { encodeFunctionData, erc20Abi, type Address } from 'viem';
import type { PreparedCall } from './types.ts';

export function prepareTransfer(params: { token: Address; to: Address; amount: bigint }): PreparedCall {
  return {
    target: params.token,
    data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [params.to, params.amount] }),
    flows: [{ asset: params.token, direction: 'OUTFLOW', amount: params.amount }],
    transfer: { token: params.token, recipient: params.to, amount: params.amount },
    description: `transfer ${params.amount} base units of ${params.token} to ${params.to}`,
  };
}

/** An approval moves no funds, so it has no flows: the mandate should constrain the spender (word 0). */
export function prepareApprove(params: { token: Address; spender: Address; amount: bigint }): PreparedCall {
  return {
    target: params.token,
    data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [params.spender, params.amount] }),
    flows: [],
    requiredAddresses: [{ index: erc20Words.approve.spender, address: params.spender }],
    description: `approve ${params.spender} to spend ${params.amount} base units of ${params.token}`,
  };
}

/** Calldata word indexes (after the selector) for mandate constraints. */
export const erc20Words = {
  transfer: { to: 0, amount: 1 },
  approve: { spender: 0, amount: 1 },
} as const;
