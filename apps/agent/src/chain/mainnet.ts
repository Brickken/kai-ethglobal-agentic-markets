import { erc20Abi, getAddress, isAddressEqual, parseAbi, type Address, type PublicClient } from 'viem';

/**
 * Ethereum mainnet contracts the fork uses. They are starting points only: verifyMainnetContracts checks each one
 * on-chain (code, symbol, decimals, and the links between router, quoter, factory and pool) before anything uses it.
 */
export const MAINNET = {
  USDC: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
  WETH: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
  uniswapV3Factory: '0x1F98431c8aD98523631AE4a59f267346ea31F984',
  swapRouter02: '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45',
  quoterV2: '0x61fFE014bA17989E743c5F6cB21bF9697530B21e',
  /** Chainlink ETH / USD aggregator proxy. */
  ethUsdFeed: '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419',
} as const satisfies Record<string, Address>;

/** Pool key used in the deployment file: `<token0 symbol>/<token1 symbol>-<fee>` sorted as the pool sorts them. */
export const WETH_USDC_POOL = 'USDC/WETH-500';

const factoryAbi = parseAbi(['function getPool(address, address, uint24) view returns (address)']);
const peripheryAbi = parseAbi(['function factory() view returns (address)', 'function WETH9() view returns (address)']);
const poolAbi = parseAbi([
  'function token0() view returns (address)',
  'function token1() view returns (address)',
  'function fee() view returns (uint24)',
  'function liquidity() view returns (uint128)',
]);
const feedAbi = parseAbi(['function description() view returns (string)', 'function decimals() view returns (uint8)']);

export interface VerifiedMainnet {
  tokens: { USDC: Address; WETH: Address };
  uniswapV3: { factory: Address; swapRouter02: Address; quoterV2: Address; pools: Record<string, Address> };
  priceFeeds: { 'ETH/USD': Address };
}

/** Reads every MAINNET contract on the given chain (a mainnet fork) and throws on the first mismatch. */
export async function verifyMainnetContracts(client: Pick<PublicClient, 'getCode' | 'readContract'>) {
  const fail = (message: string): never => {
    throw new Error(`Mainnet contract check failed: ${message}`);
  };
  for (const [name, address] of Object.entries(MAINNET)) {
    const code = await client.getCode({ address });
    if (!code || code === '0x') fail(`${name} ${address} has no code`);
  }

  const token = async (address: Address, symbol: string, decimals: number) => {
    const [actualSymbol, actualDecimals] = await Promise.all([
      client.readContract({ address, abi: erc20Abi, functionName: 'symbol' }),
      client.readContract({ address, abi: erc20Abi, functionName: 'decimals' }),
    ]);
    if (actualSymbol !== symbol || actualDecimals !== decimals) {
      fail(`${address} is ${actualSymbol}/${actualDecimals}, expected ${symbol}/${decimals}`);
    }
  };
  await token(MAINNET.USDC, 'USDC', 6);
  await token(MAINNET.WETH, 'WETH', 18);

  for (const name of ['swapRouter02', 'quoterV2'] as const) {
    const factory = await client.readContract({ address: MAINNET[name], abi: peripheryAbi, functionName: 'factory' });
    if (!isAddressEqual(factory, MAINNET.uniswapV3Factory)) fail(`${name} points to factory ${factory}`);
    const weth = await client.readContract({ address: MAINNET[name], abi: peripheryAbi, functionName: 'WETH9' });
    if (!isAddressEqual(weth, MAINNET.WETH)) fail(`${name} points to WETH9 ${weth}`);
  }

  const pool = getAddress(
    await client.readContract({
      address: MAINNET.uniswapV3Factory,
      abi: factoryAbi,
      functionName: 'getPool',
      args: [MAINNET.USDC, MAINNET.WETH, 500],
    }),
  );
  const [token0, token1, fee, liquidity] = await Promise.all([
    client.readContract({ address: pool, abi: poolAbi, functionName: 'token0' }),
    client.readContract({ address: pool, abi: poolAbi, functionName: 'token1' }),
    client.readContract({ address: pool, abi: poolAbi, functionName: 'fee' }),
    client.readContract({ address: pool, abi: poolAbi, functionName: 'liquidity' }),
  ]);
  if (!isAddressEqual(token0, MAINNET.USDC) || !isAddressEqual(token1, MAINNET.WETH) || fee !== 500) {
    fail(`pool ${pool} is ${token0}/${token1}/${fee}`);
  }
  if (liquidity === 0n) fail(`pool ${pool} has no in-range liquidity`);

  const description = await client.readContract({
    address: MAINNET.ethUsdFeed,
    abi: feedAbi,
    functionName: 'description',
  });
  if (description !== 'ETH / USD') fail(`price feed ${MAINNET.ethUsdFeed} is "${description}"`);

  return {
    tokens: { USDC: MAINNET.USDC, WETH: MAINNET.WETH },
    uniswapV3: {
      factory: MAINNET.uniswapV3Factory,
      swapRouter02: MAINNET.swapRouter02,
      quoterV2: MAINNET.quoterV2,
      pools: { [WETH_USDC_POOL]: pool },
    },
    priceFeeds: { 'ETH/USD': MAINNET.ethUsdFeed },
  } satisfies VerifiedMainnet;
}
