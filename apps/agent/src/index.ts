import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { readSnapshots, type ForecastSnapshot } from '@kai/forecast';
import { replayTransfers } from '@kai/sim';
import { serve } from '@hono/node-server';
import { hederaMirrorNodeUrl, standaloneExecutorFactoryAbi, supportsEip7702 } from '@kai/shared';
import { isAddressEqual, type Address } from 'viem';
import { quoteExactInputSingle, readPoolEthUsd } from './actions/uniswapV3.ts';
import type { UniswapSwapConfig } from './agent/skills/uniswapSwap.ts';
import { ClaudeGoalRunner } from './agent/claudeRunner.ts';
import { buildSystemPrompt } from './agent/prompt.ts';
import { RunManager } from './agent/runs.ts';
import { type IntervalTrigger, startIntervalTrigger } from './agent/intervalTrigger.ts';
import { createKaiTools } from './agent/tools.ts';
import { createApp } from './api/server.ts';
import { HcsAuditService, HieroHcsPublisher } from './audit/hcs.ts';
import { createChainContext } from './chain/clients.ts';
import { loadDeployments } from './chain/deployments.ts';
import { WETH_USDC_POOL } from './chain/mainnet.ts';
import { ExecutionService } from './chain/execution.ts';
import { HederaMirrorClient } from './chain/hederaMirror.ts';
import { MandateService } from './chain/mandate.ts';
import { TokenService } from './chain/tokens.ts';
import { loadConfig, repoRoot } from './config.ts';
import { EventBus } from './events/bus.ts';
import { forecastOutlook, type LiveMarket } from './forecast/outlook.ts';
import { JsonlEventStore } from './events/store.ts';
import { createLogger } from './logger.ts';

const config = loadConfig();
const logger = createLogger(config.logLevel);
const deployment = loadDeployments(config.deploymentsDir).get(config.chainId);
const chain = createChainContext({
  chainId: config.chainId,
  rpcUrl: config.rpcUrl,
  agentPrivateKey: config.agentPrivateKey,
  executionDeployment: deployment,
});
const bus = new EventBus(new JsonlEventStore(config.eventsFile));
const mandate = deployment ? new MandateService(chain.publicClient, deployment.agentMandate) : undefined;
const tokens = new TokenService(chain.publicClient, deployment?.tokens ?? {});
const mirrorUrl = config.hederaMirrorNodeUrl ?? hederaMirrorNodeUrl(config.chainId);
const mirrorNode = mirrorUrl ? new HederaMirrorClient(mirrorUrl) : undefined;

let audit: HcsAuditService | undefined;
if (config.hcs) {
  const publisher = new HieroHcsPublisher({
    topicId: config.hcs.topicId,
    operatorId: config.hcs.operatorId,
    operatorKey: config.hcs.operatorKey,
  });
  audit = new HcsAuditService({ bus, publisher, logger });
  audit.start();
  void audit.retryPending().catch((error) => {
    logger.warn({ err: error }, 'Startup HCS audit retry failed');
  });
}

// Uniswap Swap skill: router and quoter come from the verified deployment, tokens default to its USDC and WETH.
let uniswapSwap: UniswapSwapConfig | undefined;
let swapUnavailable: string | undefined;
if (config.swap) {
  const venue = deployment?.uniswapV3;
  const tokenIn = config.swap.tokenIn ?? deployment?.tokens.USDC;
  const tokenOut = config.swap.tokenOut ?? deployment?.tokens.WETH;
  if (!venue) swapUnavailable = 'KAI_SKILL=uniswap-swap needs a deployment with uniswapV3 (run pnpm fork).';
  else if (!tokenIn || !tokenOut || isAddressEqual(tokenIn, tokenOut)) {
    swapUnavailable = 'KAI_SKILL=uniswap-swap needs two different tokens (KAI_SWAP_TOKEN_IN, KAI_SWAP_TOKEN_OUT).';
  } else {
    uniswapSwap = {
      router: venue.swapRouter02,
      quoter: venue.quoterV2,
      tokenIn,
      tokenOut,
      fee: config.swap.fee,
      slippageBps: config.swap.slippageBps,
    };
  }
}

// Forecasts: committed snapshots (pnpm forecast), compared with the live price of the pool the swap skill trades in.
let snapshots: ForecastSnapshot[] = [];
try {
  snapshots = readSnapshots();
} catch (error) {
  logger.warn({ err: error }, 'Forecast snapshots could not be read; forecasts are disabled');
}
const forecastPool = deployment?.uniswapV3?.pools[WETH_USDC_POOL];
async function liveMarket(): Promise<LiveMarket> {
  const block = await chain.publicClient.getBlock().catch(() => undefined);
  if (!block) throw new Error('The chain time for the forecast outlook is unavailable.');
  // A pool read can fail on a fork whose upstream RPC no longer serves the fork block; the band is still useful.
  const poolPrice = forecastPool
    ? await readPoolEthUsd(chain.publicClient, forecastPool).catch(() => {
        logger.warn('Pool price for the forecast outlook is unavailable');
        return undefined;
      })
    : undefined;
  return { chainTime: Number(block.timestamp), poolPrice };
}
const forecastsEnabled = snapshots.length > 0;

const disabledReason = !deployment
  ? `No deployment for chain ${config.chainId} in ${config.deploymentsDir}. Run the Foundry deploy script first.`
  : swapUnavailable
    ? swapUnavailable
    : !chain.agent
      ? 'AGENT_PRIVATE_KEY is not set.'
      : !config.principalAddress
        ? 'PRINCIPAL_ADDRESS is not set.'
        : !config.runApiToken
          ? 'KAI_RUN_API_TOKEN is not set.'
          : undefined;

let executor: Address | undefined;
if (deployment && config.principalAddress) {
  executor = supportsEip7702(config.chainId)
    ? config.principalAddress
    : await chain.publicClient.readContract({
        address: deployment.standaloneExecutorFactory,
        abi: standaloneExecutorFactoryAbi,
        functionName: 'executorOf',
        args: [config.principalAddress],
      });
}

let runs: RunManager | undefined;
if (
  deployment &&
  mandate &&
  chain.agent &&
  config.principalAddress &&
  config.runApiToken &&
  executor &&
  !swapUnavailable
) {
  const principal = config.principalAddress;
  const execution = new ExecutionService({
    chain,
    mandate,
    bus,
    logger,
    enforcementDemo: config.enforcementDemo,
    tokens,
    mirrorNode,
  });
  // Recover any pending or unexplained reverted transaction persisted before a service restart.
  void execution.reconcilePending().catch((error) => {
    logger.warn({ err: error }, 'Startup transaction reconciliation failed');
  });
  const systemPrompt = buildSystemPrompt({
    chainName: chain.chain.name,
    chainId: config.chainId,
    agent: chain.agent.address,
    principal,
    executor,
    tokens: tokens.known,
    treasuryTransfer: config.treasuryTransfer,
    uniswapSwap,
    forecasts: forecastsEnabled,
    venues:
      !config.treasuryTransfer && !uniswapSwap && config.uniswapV3SwapRouter
        ? [`Uniswap v3 SwapRouter02: ${config.uniswapV3SwapRouter}`]
        : [],
  });
  const toolDeps = {
    chainId: config.chainId,
    agent: chain.agent.address,
    principal,
    executor,
    mandate,
    execution,
    tokens,
    bus,
    treasuryTransfer: config.treasuryTransfer,
    uniswapV3SwapRouter: config.uniswapV3SwapRouter,
    uniswapSwap,
    quoteSwap: uniswapSwap
      ? (params: { tokenIn: Address; tokenOut: Address; fee: number; amountIn: bigint }) =>
          quoteExactInputSingle(chain.publicClient, { quoter: uniswapSwap.quoter, ...params })
      : undefined,
    forecastOutlook: forecastsEnabled ? async () => forecastOutlook(snapshots, await liveMarket()) : undefined,
  };
  const runner = new ClaudeGoalRunner({
    client: new Anthropic(),
    model: config.model,
    effort: config.effort,
    maxIterations: config.maxIterations,
    systemPrompt,
    tools: (runId) => createKaiTools(toolDeps, runId),
    bus,
    chainId: config.chainId,
    logger,
  });
  runs = new RunManager({
    runner,
    reconcilePending: () => execution.reconcilePending(),
    bus,
    logger,
    identity: { agent: chain.agent.address, principal, chainId: config.chainId },
  });
} else {
  logger.warn({ reason: disabledReason }, 'Agent runs are disabled; the API serves events and status only');
}

const contractsDir = resolve(repoRoot, 'contracts');
const replayAvailable =
  existsSync(resolve(contractsDir, 'script', 'ReplayTransfers.s.sol')) &&
  existsSync(resolve(contractsDir, 'src', 'rams', 'AgentMandate.sol'));
let trigger: IntervalTrigger | undefined;
const app = createApp({
  bus,
  runs,
  mandate,
  tokens,
  audit,
  logger,
  corsOrigin: config.corsOrigin,
  ...(replayAvailable
    ? {
        replayTransfers: (preview) =>
          replayTransfers(preview, { contractsDir, ethereumRpcUrl: config.simulationEthereumRpcUrl }),
      }
    : {}),
  ...(config.runApiToken ? { runApiToken: config.runApiToken } : {}),
  intervalTrigger: () => trigger?.status() ?? { status: 'disabled' },
  ...(forecastsEnabled
    ? {
        forecasts: {
          snapshots: () => snapshots,
          live: liveMarket,
          // The simulator uses its own fixture; the router is only the allowed recipient of the replayed outflows.
          previewRecipient: deployment?.uniswapV3?.swapRouter02 ?? '0x0000000000000000000000000000000000000020',
        },
      }
    : {}),
  mandateTargets: () => [
    ...Object.entries(tokens.known).map(([symbol, target]) => ({ target, label: symbol })),
    ...(deployment?.uniswapV3 ? [{ target: deployment.uniswapV3.swapRouter02, label: 'Uniswap v3 SwapRouter02' }] : []),
  ],
  status: {
    chainId: config.chainId,
    agent: chain.agent?.address,
    principal: config.principalAddress,
    executor,
    model: config.model,
    registry: deployment?.agentMandate,
    tokens: tokens.known,
    skill: config.skill ?? null,
    treasuryTransfer: config.treasuryTransfer,
    ...(uniswapSwap
      ? {
          uniswapSwap: {
            router: uniswapSwap.router,
            tokenIn: uniswapSwap.tokenIn,
            tokenOut: uniswapSwap.tokenOut,
            fee: uniswapSwap.fee,
          },
        }
      : {}),
    hcs: audit
      ? { enabled: true, topicId: audit.topicId, topicExplorerUrl: audit.topicExplorerUrl }
      : { enabled: false },
    enforcementDemo: config.enforcementDemo,
    disabledReason,
  },
});

const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, (info) => {
  logger.info(
    {
      url: `http://${info.address}:${info.port}`,
      chainId: config.chainId,
      model: config.model,
      hcsTopicId: audit?.topicId,
    },
    'Kai agent API listening',
  );
  if (runs && config.trigger) {
    trigger = startIntervalTrigger({ runs, logger, ...config.trigger });
  }
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    trigger?.stop();
    audit?.stop();
    logger.info({ signal }, 'shutting down');
    server.close(() => process.exit(0));
  });
}
