import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  encodeAbiParameters,
  erc20Abi,
  http,
  keccak256,
  maxUint256,
  parseAbi,
  parseEther,
  parseUnits,
  toHex,
  type Address,
  type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';
import { deploymentSchema, type Deployment } from '@kai/shared';
import { swapRouter02Abi } from '../actions/uniswapV3.ts';
import { bootstrapPrincipal, grantSwapMandate } from './bootstrap.ts';
import { createChainContext } from './clients.ts';
import { verifyMainnetContracts, WETH_USDC_POOL } from './mainnet.ts';

/** Anvil's well-known development keys (accounts 0–3). They hold value only on local chains. */
export const ANVIL_KEYS = {
  deployer: '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
  principal: '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
  agent: '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a',
  treasury: '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6',
} as const satisfies Record<string, Hex>;

export const FORK_CHAIN_ID = foundry.id;
const foundryPath = [join(homedir(), '.foundry', 'bin'), process.env.PATH].join(':');

export interface AnvilFork {
  process: ChildProcess;
  rpcUrl: string;
  blockNumber: number;
  stop(): void;
}

/**
 * Starts Anvil as a fork of `forkUrl` at a pinned block, with chain id 31337 so the deploy script and the agent use
 * their local paths. Without a block number it pins the source chain's latest block and returns it.
 */
export async function startAnvilFork(options: {
  forkUrl: string;
  blockNumber?: number | undefined;
  port?: number | undefined;
  silent?: boolean | undefined;
}): Promise<AnvilFork> {
  const port = options.port ?? 8545;
  const rpcUrl = `http://127.0.0.1:${port}`;
  const source = createPublicClient({ transport: http(options.forkUrl) });
  const blockNumber = options.blockNumber ?? Number(await source.getBlockNumber());
  const child = spawn(
    'anvil',
    [
      '--fork-url',
      options.forkUrl,
      '--fork-block-number',
      String(blockNumber),
      '--chain-id',
      String(FORK_CHAIN_ID),
      '--port',
      String(port),
      ...(options.silent === false ? [] : ['--silent']),
    ],
    { env: { ...process.env, PATH: foundryPath }, stdio: ['ignore', 'inherit', 'inherit'] },
  );
  const exited = new Promise<never>((_, reject) =>
    child.once('exit', (code) => reject(new Error(`anvil exited with code ${code ?? 'null'}`))),
  );
  const local = createPublicClient({ chain: foundry, transport: http(rpcUrl) });
  const ready = (async () => {
    for (let attempt = 0; ; attempt++) {
      try {
        await local.getChainId();
        return;
      } catch (error) {
        if (attempt > 300) throw error;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  })();
  try {
    await Promise.race([ready, exited]);
  } catch (error) {
    child.kill();
    throw error;
  }
  exited.catch(() => {});
  return { process: child, rpcUrl, blockNumber, stop: () => child.kill() };
}

/**
 * Clears code at accounts the fork copied from the source chain. Anvil's default accounts carry EIP-7702 delegations
 * on mainnet; the local actors must start as plain EOAs.
 */
export async function clearAccountCode(rpcUrl: string, accounts: readonly Address[]): Promise<void> {
  const test = createTestClient({ chain: foundry, mode: 'anvil', transport: http(rpcUrl) });
  for (const address of accounts) {
    await test.setCode({ address, bytecode: '0x' });
  }
}

/** Runs contracts/script/Deploy.s.sol against the local chain and returns the deployment it wrote. */
export function deployRams(options: { rpcUrl: string; contractsDir: string; deployerKey: Hex }): Deployment {
  const result = spawnSync(
    'forge',
    ['script', 'script/Deploy.s.sol', '--rpc-url', options.rpcUrl, '--broadcast', '--slow'],
    {
      cwd: options.contractsDir,
      encoding: 'utf8',
      env: { ...process.env, PATH: foundryPath, PRIVATE_KEY_DEPLOYER_ANVIL: options.deployerKey },
    },
  );
  if (result.status !== 0) {
    throw new Error(`forge script failed:\n${result.stdout}\n${result.stderr}`);
  }
  return readDeployment(deploymentFile(options.contractsDir));
}

export const deploymentFile = (contractsDir: string) => join(contractsDir, 'deployments', `${FORK_CHAIN_ID}.json`);

export function readDeployment(file: string): Deployment {
  return deploymentSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
}

/** Merges fields into the deployment file, validating the result against the shared schema. */
export function updateDeployment(file: string, patch: Partial<Deployment>): Deployment {
  const next = deploymentSchema.parse({ ...readDeployment(file), ...patch });
  writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

// A fork fetches untouched state from the remote RPC on first use, so local calls can take far longer than usual.
const forkTransport = (rpcUrl: string) => http(rpcUrl, { timeout: 120_000 });
const testClient = (rpcUrl: string) =>
  createTestClient({ chain: foundry, mode: 'anvil', transport: forkTransport(rpcUrl) });
const localClient = (rpcUrl: string) => createPublicClient({ chain: foundry, transport: forkTransport(rpcUrl) });

/**
 * Sets an ERC-20 balance on a fork by writing the token's balance mapping. The mapping slot is found by probing:
 * a candidate slot is kept only if balanceOf then returns the written value, otherwise it is restored.
 */
export async function dealErc20(rpcUrl: string, token: Address, holder: Address, amount: bigint): Promise<void> {
  const test = testClient(rpcUrl);
  const client = localClient(rpcUrl);
  for (let slot = 0n; slot < 64n; slot++) {
    const key = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [holder, slot]));
    const previous = await client.getStorageAt({ address: token, slot: key });
    await test.setStorageAt({ address: token, index: key, value: toHex(amount, { size: 32 }) });
    const balance = await client.readContract({
      address: token,
      abi: erc20Abi,
      functionName: 'balanceOf',
      args: [holder],
    });
    if (balance === amount) return;
    await test.setStorageAt({ address: token, index: key, value: previous ?? toHex(0n, { size: 32 }) });
  }
  throw new Error(`Could not find the balance slot of ${token}`);
}

export interface PreparedFork {
  deployment: Deployment;
  accounts: Record<keyof typeof ANVIL_KEYS, Address>;
  treasury: Address;
}

/**
 * Prepares a running mainnet fork for Kai: clears the development accounts, deploys RAMS, verifies the mainnet
 * contracts and records them, funds the principal with real USDC and WETH, and grants two mandates: treasury-only
 * transfers of USDC (1,000 per transaction, 5,000 in total) and USDC → WETH swaps on Uniswap v3 (5,000 per swap,
 * 20,000 in total).
 */
export async function prepareMainnetFork(options: {
  rpcUrl: string;
  contractsDir: string;
  blockNumber: number;
  treasury?: Address | undefined;
  log?: (message: string) => void;
}): Promise<PreparedFork> {
  const log = options.log ?? (() => {});
  const accounts = Object.fromEntries(
    Object.entries(ANVIL_KEYS).map(([role, key]) => [role, privateKeyToAccount(key).address]),
  ) as PreparedFork['accounts'];
  const treasury = options.treasury ?? accounts.treasury;
  const test = testClient(options.rpcUrl);
  await clearAccountCode(options.rpcUrl, [...Object.values(accounts), treasury]);
  for (const address of Object.values(accounts)) {
    await test.setBalance({ address, value: parseEther('1000') });
  }

  log('Deploying RAMS');
  deployRams({ rpcUrl: options.rpcUrl, contractsDir: options.contractsDir, deployerKey: ANVIL_KEYS.deployer });

  log('Verifying mainnet tokens, Uniswap v3 and Chainlink contracts');
  const verified = await verifyMainnetContracts(localClient(options.rpcUrl));
  const deployment = updateDeployment(deploymentFile(options.contractsDir), {
    fork: { sourceChainId: 1, blockNumber: options.blockNumber },
    tokens: verified.tokens,
    uniswapV3: verified.uniswapV3,
    priceFeeds: verified.priceFeeds,
  });

  log('Funding the principal with 100,000 USDC and 50 WETH');
  await dealErc20(options.rpcUrl, verified.tokens.USDC, accounts.principal, parseUnits('100000', 6));
  await dealErc20(options.rpcUrl, verified.tokens.WETH, accounts.principal, parseEther('50'));

  const chain = createChainContext({
    chainId: FORK_CHAIN_ID,
    rpcUrl: options.rpcUrl,
    agentPrivateKey: ANVIL_KEYS.agent,
  });
  await bootstrapPrincipal({
    chain,
    rpcUrl: options.rpcUrl,
    deployment,
    deployer: privateKeyToAccount(ANVIL_KEYS.deployer),
    principal: privateKeyToAccount(ANVIL_KEYS.principal),
    agent: accounts.agent,
    token: verified.tokens.USDC,
    treasury,
    log,
  });
  await grantSwapMandate({
    chain,
    rpcUrl: options.rpcUrl,
    deployment,
    principal: privateKeyToAccount(ANVIL_KEYS.principal),
    agent: accounts.agent,
    executor: accounts.principal,
    router: verified.uniswapV3.swapRouter02,
    tokenIn: verified.tokens.USDC,
    tokenOut: verified.tokens.WETH,
    log,
  });
  return { deployment, accounts, treasury };
}

const poolAbi = parseAbi([
  'function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16, uint16, uint16, uint8, bool)',
  'function token0() view returns (address)',
  'function token1() view returns (address)',
  'function fee() view returns (uint24)',
]);
const Q96 = 2n ** 96n;
/** Account that moves fork prices. Impersonated, so it needs no key. */
export const PRICE_MOVER: Address = '0x00000000000000000000000000000000004b4149';

/** USD per ETH in the USDC/WETH pool (token0 USDC with 6 decimals, token1 WETH with 18). */
export function ethUsdFromSqrtPrice(sqrtPriceX96: bigint): number {
  const wethPerUsdcRaw = Number((sqrtPriceX96 * sqrtPriceX96 * 10n ** 18n) / Q96 / Q96) / 1e18;
  return 1e12 / wethPerUsdcRaw;
}

/**
 * Moves the ETH price of the fork's USDC/WETH pool by `percent` (e.g. 5 or -10) with one swap from an impersonated
 * account, bounded by the pool's own price limit so it stops exactly at the target. Prices on a fork are frozen at the
 * fork block otherwise. Returns the pool's ETH price before and after.
 */
export async function moveEthPrice(options: { rpcUrl: string; deployment: Deployment; percent: number }) {
  const { rpcUrl, deployment, percent } = options;
  const pool = deployment.uniswapV3?.pools[WETH_USDC_POOL];
  const router = deployment.uniswapV3?.swapRouter02;
  if (!pool || !router) throw new Error('The deployment has no verified USDC/WETH pool: run pnpm fork first');
  if (!(percent > -90 && percent < 900 && percent !== 0))
    throw new Error('percent must be non-zero, above -90 and below 900');

  const client = localClient(rpcUrl);
  const test = testClient(rpcUrl);
  const [[sqrtBefore], token0, token1, fee] = await Promise.all([
    client.readContract({ address: pool, abi: poolAbi, functionName: 'slot0' }),
    client.readContract({ address: pool, abi: poolAbi, functionName: 'token0' }),
    client.readContract({ address: pool, abi: poolAbi, functionName: 'token1' }),
    client.readContract({ address: pool, abi: poolAbi, functionName: 'fee' }),
  ]);
  // The pool prices token1 (WETH) in token0 (USDC) units inversely: a higher ETH price is a lower sqrtPrice.
  const scale = 10n ** 12n;
  const target = (sqrtBefore * BigInt(Math.round(1e12 / Math.sqrt(1 + percent / 100)))) / scale;
  const zeroForOne = target < sqrtBefore;
  const [tokenIn, tokenOut] = zeroForOne ? [token0, token1] : [token1, token0];

  await test.impersonateAccount({ address: PRICE_MOVER });
  try {
    await test.setBalance({ address: PRICE_MOVER, value: parseEther('10') });
    const amountIn = zeroForOne ? parseUnits('1000000000', 6) : parseEther('1000000');
    await dealErc20(rpcUrl, tokenIn, PRICE_MOVER, amountIn);
    const wallet = createWalletClient({ chain: foundry, transport: forkTransport(rpcUrl), account: PRICE_MOVER });
    const confirm = async (step: string, hash: Hex) => {
      const receipt = await client.waitForTransactionReceipt({ hash });
      if (receipt.status !== 'success') {
        const tx = await client.getTransaction({ hash });
        throw new Error(`Price move ${step} transaction ${hash} reverted (gas used ${receipt.gasUsed} of ${tx.gas})`);
      }
    };
    await confirm(
      'approve',
      await wallet.writeContract({
        address: tokenIn,
        abi: erc20Abi,
        functionName: 'approve',
        args: [router, maxUint256],
      }),
    );
    // Simulate first so a failure reports the revert reason instead of a bare reverted receipt.
    const { request } = await client.simulateContract({
      account: PRICE_MOVER,
      address: router,
      abi: swapRouter02Abi,
      functionName: 'exactInputSingle',
      args: [
        {
          tokenIn,
          tokenOut,
          fee,
          recipient: PRICE_MOVER,
          amountIn,
          amountOutMinimum: 0n,
          sqrtPriceLimitX96: target,
        },
      ],
    });
    // Fixed gas: estimates on a fork's cold state can fall short when the swap crosses many ticks.
    await confirm('swap', await wallet.writeContract({ ...request, gas: 5_000_000n }));
  } finally {
    await test.stopImpersonatingAccount({ address: PRICE_MOVER });
  }
  const [sqrtAfter] = await client.readContract({ address: pool, abi: poolAbi, functionName: 'slot0' });
  return { before: ethUsdFromSqrtPrice(sqrtBefore), after: ethUsdFromSqrtPrice(sqrtAfter) };
}
