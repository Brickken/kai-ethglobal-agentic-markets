import { isAddressEqual, type Address } from 'viem';
import { formatSkillInstructions } from './common.ts';

export interface UniswapSwapConfig {
  router: Address;
  quoter: Address;
  tokenIn: Address;
  tokenOut: Address;
  fee: number;
  /** Slippage tolerance applied to the QuoterV2 quote, in basis points. */
  slippageBps: number;
}

export function uniswapSwapInstructions(config: UniswapSwapConfig, options: { forecasts?: boolean } = {}): string {
  return formatSkillInstructions('Uniswap Swap', [
    `Venue: Uniswap v3 SwapRouter02 ${config.router} (pool fee ${config.fee})`,
    `Sell token: ${config.tokenIn}`,
    `Buy token: ${config.tokenOut}`,
    'Read the mandate for the router and the executor balances before planning a swap.',
    `The swap tool quotes the pool and sets the minimum output itself (${config.slippageBps / 100}% slippage); never ` +
      'invent prices or minimum outputs.',
    ...(options.forecasts
      ? [
          'Call get_forecast before sizing a swap: it shows where the live pool price sits in the ETH/USD forecast ' +
            'band. Forecasts are scenario inputs; stay within the mandate whatever they say.',
        ]
      : []),
  ]);
}

export function checkUniswapSwap(config: UniswapSwapConfig, tokenIn: Address, tokenOut: Address): void {
  if (!isAddressEqual(tokenIn, config.tokenIn) || !isAddressEqual(tokenOut, config.tokenOut)) {
    throw new Error('Uniswap Swap only supports the configured sell and buy tokens.');
  }
}
