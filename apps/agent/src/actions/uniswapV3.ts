import { encodeFunctionData, parseAbi, type Address, type PublicClient } from 'viem';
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

/** Uniswap v3 QuoterV2. Not a view function: it simulates the swap and is called with eth_call. */
export const quoterV2Abi = parseAbi([
  'struct QuoteExactInputSingleParams { address tokenIn; address tokenOut; uint256 amountIn; uint24 fee; uint160 sqrtPriceLimitX96; }',
  'function quoteExactInputSingle(QuoteExactInputSingleParams params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)',
]);

/** Quotes an exactInputSingle swap against the pool's current state. */
export async function quoteExactInputSingle(
  client: Pick<PublicClient, 'simulateContract'>,
  params: { quoter: Address; tokenIn: Address; tokenOut: Address; fee: number; amountIn: bigint },
): Promise<bigint> {
  const { result } = await client.simulateContract({
    address: params.quoter,
    abi: quoterV2Abi,
    functionName: 'quoteExactInputSingle',
    args: [
      {
        tokenIn: params.tokenIn,
        tokenOut: params.tokenOut,
        amountIn: params.amountIn,
        fee: params.fee,
        sqrtPriceLimitX96: 0n,
      },
    ],
  });
  return result[0];
}

/** Minimum output after slippage: the quote minus `slippageBps` basis points, rounded down. */
export function minimumOutput(quote: bigint, slippageBps: number): bigint {
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps >= 10_000) {
    throw new Error('slippageBps must be an integer between 0 and 9999');
  }
  return (quote * BigInt(10_000 - slippageBps)) / 10_000n;
}

const Q96 = 2n ** 96n;
const poolSlot0Abi = parseAbi([
  'function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16, uint16, uint16, uint8, bool)',
]);

/** USD per ETH in the USDC/WETH pool (token0 USDC with 6 decimals, token1 WETH with 18). */
export function ethUsdFromSqrtPrice(sqrtPriceX96: bigint): number {
  const wethPerUsdcRaw = Number((sqrtPriceX96 * sqrtPriceX96 * 10n ** 18n) / Q96 / Q96) / 1e18;
  return 1e12 / wethPerUsdcRaw;
}

/** The USDC/WETH pool's current ETH price in USD, from its slot0. */
export async function readPoolEthUsd(client: Pick<PublicClient, 'readContract'>, pool: Address): Promise<number> {
  const [sqrtPriceX96] = await client.readContract({ address: pool, abi: poolSlot0Abi, functionName: 'slot0' });
  return ethUsdFromSqrtPrice(sqrtPriceX96);
}
