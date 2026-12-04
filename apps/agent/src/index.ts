import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { replayTransfers } from '@kai/sim';
import { serve } from '@hono/node-server';
import { standaloneExecutorFactoryAbi, supportsEip7702 } from '@kai/shared';
import { ClaudeGoalRunner } from './agent/claudeRunner.ts';
import { buildSystemPrompt } from './agent/prompt.ts';
import { RunManager } from './agent/runs.ts';
import { startIntervalTrigger } from './agent/intervalTrigger.ts';
import { createKaiTools } from './agent/tools.ts';
import { createApp } from './api/server.ts';
import { createChainContext } from './chain/clients.ts';
import { loadDeployments } from './chain/deployments.ts';
import { ExecutionService } from './chain/execution.ts';
import { MandateService } from './chain/mandate.ts';
import { TokenService } from './chain/tokens.ts';
import { loadConfig, repoRoot } from './config.ts';
import { EventBus } from './events/bus.ts';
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

const disabledReason = !deployment
  ? `No deployment for chain ${config.chainId} in ${config.deploymentsDir}. Run the Foundry deploy script first.`
  : !chain.agent
    ? 'AGENT_PRIVATE_KEY is not set.'
    : !config.principalAddress
      ? 'PRINCIPAL_ADDRESS is not set.'
      : !config.runApiToken
        ? 'KAI_RUN_API_TOKEN is not set.'
        : undefined;

let runs: RunManager | undefined;
if (deployment && mandate && chain.agent && config.principalAddress && config.runApiToken) {
  const principal = config.principalAddress;
  const executor = supportsEip7702(config.chainId)
    ? principal
    : await chain.publicClient.readContract({
        address: deployment.standaloneExecutorFactory,
        abi: standaloneExecutorFactoryAbi,
        functionName: 'executorOf',
        args: [principal],
      });
  const execution = new ExecutionService({ chain, mandate, bus, logger, enforcementDemo: config.enforcementDemo });
  const systemPrompt = buildSystemPrompt({
    chainName: chain.chain.name,
    chainId: config.chainId,
    agent: chain.agent.address,
    principal,
    executor,
    tokens: tokens.known,
    treasuryTransfer: config.treasuryTransfer,
    venues:
      !config.treasuryTransfer && config.uniswapV3SwapRouter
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
const app = createApp({
  bus,
  runs,
  mandate,
  logger,
  corsOrigin: config.corsOrigin,
  ...(replayAvailable
    ? {
        replayTransfers: (preview) =>
          replayTransfers(preview, { contractsDir, ethereumRpcUrl: config.simulationEthereumRpcUrl }),
      }
    : {}),
  ...(config.runApiToken ? { runApiToken: config.runApiToken } : {}),
  status: {
    chainId: config.chainId,
    agent: chain.agent?.address,
    principal: config.principalAddress,
    model: config.model,
    registry: deployment?.agentMandate,
    tokens: tokens.known,
    enforcementDemo: config.enforcementDemo,
    disabledReason,
  },
});

let stopTrigger: (() => void) | undefined;
const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, (info) => {
  logger.info(
    { url: `http://${info.address}:${info.port}`, chainId: config.chainId, model: config.model },
    'Kai agent API listening',
  );
  if (runs && config.trigger) {
    stopTrigger = startIntervalTrigger({ runs, logger, ...config.trigger });
  }
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    stopTrigger?.();
    logger.info({ signal }, 'shutting down');
    server.close(() => process.exit(0));
  });
}
