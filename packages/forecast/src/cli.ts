// Builds a forecast snapshot of WETH (the Uniswap Swap skill's pair) from the real Chainlink ETH / USD history.
//   pnpm forecast                          baseline model, history up to the fork block in contracts/deployments/31337.json
//   pnpm forecast --model timesfm-2.5      needs the local sidecar: pnpm forecast:serve
//   pnpm forecast --until-block 21500000 --days 30 --horizon 48
// Env: FORECAST_RPC_URL or FORK_RPC_URL (a mainnet RPC; no archive access needed), read from the environment or from
// apps/agent/.env (or KAI_ENV_FILE). Optional KAI_TIMESFM_URL (default http://127.0.0.1:4811).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { deploymentSchema } from '@kai/shared';
import { createPublicClient, getAddress, http, type Address } from 'viem';
import { mainnet } from 'viem/chains';
import { readChainlinkHistory, resampleRounds } from './chainlink.ts';
import { baselineForecaster, createTimesfmForecaster, type Forecaster } from './forecasters.ts';
import { SNAPSHOT_DIR, buildForecastSnapshot } from './snapshot.ts';
import { FORECAST_MODELS, type ForecastModel } from './types.ts';

const repoRoot = resolve(import.meta.dirname, '..', '..', '..');
/** Chainlink ETH / USD aggregator proxy on Ethereum mainnet; checked on-chain below before use. */
const MAINNET_ETH_USD = '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419';
const TICK_HOURS = 1;

const arg = (name: string) => {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
};
const positiveInt = (name: string, fallback: number) => {
  const value = Number(arg(name) ?? fallback);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`--${name} must be a positive integer`);
  return value;
};

const envFile = join(repoRoot, 'apps', 'agent', process.env.KAI_ENV_FILE?.trim() || '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const model = (arg('model') ?? 'baseline') as ForecastModel;
if (!FORECAST_MODELS.includes(model)) throw new Error(`--model must be one of ${FORECAST_MODELS.join(', ')}`);
const horizon = positiveInt('horizon', 48);
const days = positiveInt('days', 30);
const rpcUrl = (process.env.FORECAST_RPC_URL || process.env.FORK_RPC_URL)?.trim();
if (!rpcUrl) throw new Error('Set FORECAST_RPC_URL or FORK_RPC_URL to a mainnet RPC URL');

const forkDeployment = join(repoRoot, 'contracts', 'deployments', '31337.json');
const deployment = existsSync(forkDeployment)
  ? deploymentSchema.parse(JSON.parse(readFileSync(forkDeployment, 'utf8')))
  : undefined;
const feed = getAddress((deployment?.priceFeeds?.['ETH/USD'] ?? MAINNET_ETH_USD) as Address);

const client = createPublicClient({ chain: mainnet, transport: http(rpcUrl, { timeout: 60_000 }) });
const chainId = await client.getChainId();
if (chainId !== 1) throw new Error(`The forecast RPC must be Ethereum mainnet, got chain ${chainId}`);
const multicall = await client.getCode({ address: mainnet.contracts.multicall3.address });
if (!multicall || multicall === '0x') throw new Error('Multicall3 has no code on this RPC');

const untilBlock = BigInt(arg('until-block') ?? deployment?.fork?.blockNumber ?? (await client.getBlockNumber()));
const untilTime = Number((await client.getBlock({ blockNumber: untilBlock })).timestamp);
const sinceTime = untilTime - days * 24 * 3600;

console.log(`- Reading ${feed} rounds for ${days} days up to block ${untilBlock}`);
const history = await readChainlinkHistory(client, { feed, sinceTime, untilTime });
if (history.description !== 'ETH / USD') throw new Error(`${feed} is "${history.description}", expected "ETH / USD"`);
const firstRound = history.rounds[0];
const lastRound = history.rounds.at(-1);
if (!firstRound || !lastRound) throw new Error('No Chainlink rounds in range');
const closes = resampleRounds(history.rounds, { end: untilTime, tickHours: TICK_HOURS, points: days * 24 });

const forecaster: Forecaster =
  model === 'baseline' ? baselineForecaster : createTimesfmForecaster({ url: process.env.KAI_TIMESFM_URL?.trim() });
console.log(
  `- ${history.rounds.length} rounds -> ${closes.length} hourly prices; forecasting ${horizon}h with ${model}`,
);
const startedAt = performance.now();
const snapshot = await buildForecastSnapshot(forecaster, {
  asset: { id: 'weth', symbol: 'WETH', name: 'Wrapped Ether', quote: 'USD' },
  source: {
    kind: 'chainlink',
    chainId,
    feed,
    description: history.description,
    untilBlock: Number(untilBlock),
    untilTime,
    readAtBlock: Number(history.readAtBlock),
    fromRound: firstRound.roundId.toString(),
    toRound: lastRound.roundId.toString(),
    rounds: history.rounds.length,
  },
  tickHours: TICK_HOURS,
  closes,
  horizon,
  createdAt: new Date().toISOString(),
});

const file = join(SNAPSHOT_DIR, `${snapshot.id}.json`);
writeFileSync(file, `${JSON.stringify(snapshot, null, 2)}\n`);
const last = snapshot.history.at(-1) ?? 0;
const pct = (value: number | undefined) => `${((((value ?? last) - last) / last) * 100).toFixed(1)}%`;
console.log(
  `${snapshot.id}: ${Math.round(performance.now() - startedAt)} ms, last $${last.toFixed(2)}, ` +
    `T+${horizon}h p10 ${pct(snapshot.p10.at(-1))} p50 ${pct(snapshot.p50.at(-1))} p90 ${pct(snapshot.p90.at(-1))}`,
);
console.log(`Wrote ${file}`);
