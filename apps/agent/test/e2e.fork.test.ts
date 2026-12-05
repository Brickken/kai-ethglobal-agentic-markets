/**
 * End-to-end test on a mainnet fork, without the LLM: Anvil forks mainnet, RAMS is deployed on top, the mainnet
 * contracts are verified, the principal is funded with real USDC and gets the treasury mandate, then the agent's tools
 * run the Treasury Transfer rehearsal (100 confirms, 1,500 is blocked), the Uniswap Swap rehearsal on the real pool
 * (1,000 USDC confirms, 20,000 is blocked) and the price mover shifts the pool.
 * Opt-in: KAI_E2E_FORK_RPC_URL=<mainnet RPC> pnpm --filter @kai/agent test. Optional KAI_E2E_FORK_BLOCK pins the block.
 * Needs Foundry (anvil, forge) on PATH or in ~/.foundry/bin. It rewrites contracts/deployments/31337.json.
 */
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { erc20Abi, parseUnits, type Address } from 'viem';
import { quoteExactInputSingle } from '../src/actions/uniswapV3.ts';
import { createKaiTools } from '../src/agent/tools.ts';
import { createChainContext, type ChainContext } from '../src/chain/clients.ts';
import { ExecutionService } from '../src/chain/execution.ts';
import { ANVIL_KEYS, moveEthPrice, prepareMainnetFork, startAnvilFork, type AnvilFork } from '../src/chain/fork.ts';
import type { PreparedFork } from '../src/chain/fork.ts';
import { MAINNET } from '../src/chain/mainnet.ts';
import { MandateService } from '../src/chain/mandate.ts';
import { TokenService } from '../src/chain/tokens.ts';
import { repoRoot } from '../src/config.ts';
import { EventBus } from '../src/events/bus.ts';
import { createLogger } from '../src/logger.ts';

const forkUrl = process.env.KAI_E2E_FORK_RPC_URL;

// Fork state is fetched lazily from the remote RPC, so on-chain steps take longer than unit tests.
describe.skipIf(!forkUrl)('on-chain path on a mainnet fork', { timeout: 180_000 }, () => {
  let fork: AnvilFork | undefined;
  let prepared: PreparedFork;
  let chain: ChainContext;

  beforeAll(async () => {
    fork = await startAnvilFork({
      forkUrl: forkUrl!,
      blockNumber: process.env.KAI_E2E_FORK_BLOCK ? Number(process.env.KAI_E2E_FORK_BLOCK) : undefined,
      port: 8556,
    });
    prepared = await prepareMainnetFork({
      rpcUrl: fork.rpcUrl,
      contractsDir: join(repoRoot, 'contracts'),
      blockNumber: fork.blockNumber,
    });
    chain = createChainContext({ chainId: 31337, rpcUrl: fork.rpcUrl, agentPrivateKey: ANVIL_KEYS.agent });
  }, 600_000);

  afterAll(() => fork?.stop());

  const usdcBalance = (owner: Address) =>
    chain.publicClient.readContract({ address: MAINNET.USDC, abi: erc20Abi, functionName: 'balanceOf', args: [owner] });

  it('records the verified mainnet contracts in the fork deployment', () => {
    expect(prepared.deployment.fork?.sourceChainId).toBe(1);
    expect(prepared.deployment.tokens).toEqual({ USDC: MAINNET.USDC, WETH: MAINNET.WETH });
    expect(prepared.deployment.uniswapV3?.swapRouter02).toBe(MAINNET.swapRouter02);
    expect(prepared.deployment.priceFeeds?.['ETH/USD']).toBe(MAINNET.ethUsdFeed);
  });

  it('runs the Treasury Transfer rehearsal on real USDC', async () => {
    const { accounts, deployment, treasury } = prepared;
    const before = await usdcBalance(treasury);
    const mandate = new MandateService(chain.publicClient, deployment.agentMandate);
    const tokens = new TokenService(chain.publicClient, deployment.tokens);
    const bus = new EventBus();
    const tools = createKaiTools(
      {
        chainId: 31337,
        agent: accounts.agent,
        principal: accounts.principal,
        executor: accounts.principal,
        mandate,
        execution: new ExecutionService({
          chain,
          mandate,
          bus,
          logger: createLogger('silent'),
          enforcementDemo: false,
          tokens,
        }),
        tokens,
        treasuryTransfer: { token: MAINNET.USDC, recipient: treasury },
        bus,
      },
      'fork',
    );
    const transfer = tools.find((tool) => tool.name === 'transfer_token')!;

    expect(await transfer.run({ token: 'USDC', to: treasury, amount: '100' })).toContain('"status":"EXECUTED"');
    expect((await usdcBalance(treasury)) - before).toBe(parseUnits('100', 6));

    const blocked = await transfer.run({ token: 'USDC', to: treasury, amount: '1500' });
    expect(blocked).toContain('"status":"BLOCKED"');
    expect(blocked).toContain('OVER_TX_CAP');
    expect((await usdcBalance(treasury)) - before).toBe(parseUnits('100', 6));
  });

  it('swaps USDC for WETH on the real pool within the swap mandate and blocks an oversized swap', async () => {
    const { accounts, deployment } = prepared;
    const venue = deployment.uniswapV3!;
    const mandate = new MandateService(chain.publicClient, deployment.agentMandate);
    const tokens = new TokenService(chain.publicClient, deployment.tokens);
    const bus = new EventBus();
    const uniswapSwap = {
      router: venue.swapRouter02,
      quoter: venue.quoterV2,
      tokenIn: MAINNET.USDC,
      tokenOut: MAINNET.WETH,
      fee: 500,
      slippageBps: 50,
    };
    const tools = createKaiTools(
      {
        chainId: 31337,
        agent: accounts.agent,
        principal: accounts.principal,
        executor: accounts.principal,
        mandate,
        execution: new ExecutionService({
          chain,
          mandate,
          bus,
          logger: createLogger('silent'),
          enforcementDemo: false,
          tokens,
        }),
        tokens,
        bus,
        uniswapSwap,
        quoteSwap: (params) => quoteExactInputSingle(chain.publicClient, { quoter: venue.quoterV2, ...params }),
      },
      'swap',
    );
    expect(tools.map((tool) => tool.name)).toEqual(['get_mandate', 'get_balances', 'swap_exact_input']);
    const swap = tools.find((tool) => tool.name === 'swap_exact_input')!;
    const wethBalance = () =>
      chain.publicClient.readContract({
        address: MAINNET.WETH,
        abi: erc20Abi,
        functionName: 'balanceOf',
        args: [accounts.principal],
      });
    const usdcBefore = await usdcBalance(accounts.principal);
    const wethBefore = await wethBalance();

    expect(await swap.run({ tokenIn: 'USDC', tokenOut: 'WETH', amountIn: '1000' })).toContain('"status":"EXECUTED"');
    expect(usdcBefore - (await usdcBalance(accounts.principal))).toBe(parseUnits('1000', 6));
    expect(await wethBalance()).toBeGreaterThan(wethBefore);

    const blocked = await swap.run({ tokenIn: 'USDC', tokenOut: 'WETH', amountIn: '20000' });
    expect(blocked).toContain('"status":"BLOCKED"');
    expect(blocked).toContain('OVER_TX_CAP');
    expect(usdcBefore - (await usdcBalance(accounts.principal))).toBe(parseUnits('1000', 6));

    expect(await swap.run({ tokenIn: 'WETH', tokenOut: 'USDC', amountIn: '1' })).toContain('only supports');
  });

  it('moves the real pool price by the requested percentage', async () => {
    const { before, after } = await moveEthPrice({ rpcUrl: fork!.rpcUrl, deployment: prepared.deployment, percent: 2 });
    expect(after / before).toBeCloseTo(1.02, 3);
    const back = await moveEthPrice({ rpcUrl: fork!.rpcUrl, deployment: prepared.deployment, percent: -3 });
    expect(back.after / back.before).toBeCloseTo(0.97, 3);
  });
});
