import { encodeFunctionData, parseAbi, type Address } from 'viem';
import type { PreparedCall } from './types.ts';

/** Uniswap v3 SwapRouter02. Its params struct is static, so every field is a fixed calldata word. */
export const swapRouter02Abi = parseAbi([
  'struct ExactInputSingleParams { address tokenIn; address tokenOut; uint24 fee; address recipient; uint256 amountIn; uint256 amountOutMinimum; uint160 sqrtPriceLimitX96; }',
  'function exactInputSingle(ExactInputSingleParams params) payable returns (uint256 amountOut)',
]);

/** Calldata word indexes (after the selector) of exactInputSingle, for mandate constraints. */
export const exactInputSingleWords = {
  tokenIn: 0,
  tokenOut: 1,
  fee: 2,
  recipient: 3,
  amountIn: 4,
  amountOutMinimum: 5,
} as const;

export function prepareExactInputSingle(params: {
  router: Address;
  tokenIn: Address;
  tokenOut: Address;
  fee: number;
  recipient: Address;
  amountIn: bigint;
  amountOutMinimum: bigint;
}): PreparedCall {
  return {
    target: params.router,
    data: encodeFunctionData({
      abi: swapRouter02Abi,
      functionName: 'exactInputSingle',
      args: [
        {
          tokenIn: params.tokenIn,
          tokenOut: params.tokenOut,
          fee: params.fee,
          recipient: params.recipient,
          amountIn: params.amountIn,
          amountOutMinimum: params.amountOutMinimum,
          sqrtPriceLimitX96: 0n,
        },
      ],
    }),
    requiredAddresses: [
      { index: exactInputSingleWords.tokenIn, address: params.tokenIn },
      { index: exactInputSingleWords.tokenOut, address: params.tokenOut },
      { index: exactInputSingleWords.recipient, address: params.recipient },
    ],
    flows: [
      { asset: params.tokenIn, direction: 'OUTFLOW', amount: params.amountIn },
      { asset: params.tokenOut, direction: 'INFLOW', amount: params.amountOutMinimum },
    ],
    description: `swap ${params.amountIn} base units of ${params.tokenIn} for at least ${params.amountOutMinimum} of ${params.tokenOut}`,
  };
}
