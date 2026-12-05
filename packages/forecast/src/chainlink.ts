// Real price history from a Chainlink feed. Every round a feed has ever published stays in the aggregator's storage,
// so the full history can be read at the latest block of a plain (non-archive) RPC and then cut at any past time,
// such as the fork block. Nothing here is synthetic.
import { parseAbi, type Address, type PublicClient } from 'viem';

const feedAbi = parseAbi([
  'function decimals() view returns (uint8)',
  'function description() view returns (string)',
  'function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)',
  'function getRoundData(uint80 roundId) view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)',
]);

/** Proxy round ids are `phaseId << 64 | aggregatorRoundId`; history is read within the current phase. */
const PHASE_MASK = (1n << 64n) - 1n;
const BATCH = 200;

export interface PriceRound {
  roundId: bigint;
  /** Unix seconds. */
  updatedAt: number;
  price: number;
}

export interface ChainlinkHistory {
  description: string;
  decimals: number;
  readAtBlock: bigint;
  /** Rounds with `sinceTime <= updatedAt <= untilTime`, plus the last round before `sinceTime`, oldest first. */
  rounds: PriceRound[];
}

export type FeedClient = Pick<PublicClient, 'readContract' | 'multicall' | 'getBlockNumber'>;

/**
 * Reads every round of `feed` that covers `[sinceTime, untilTime]`, walking back from the latest round in multicall
 * batches. The round just before `sinceTime` is kept so the first tick has a price.
 */
export async function readChainlinkHistory(
  client: FeedClient,
  options: { feed: Address; sinceTime: number; untilTime: number },
): Promise<ChainlinkHistory> {
  const { feed, sinceTime, untilTime } = options;
  const readAtBlock = await client.getBlockNumber();
  const at = { blockNumber: readAtBlock };
  const [decimals, description, latest] = await Promise.all([
    client.readContract({ address: feed, abi: feedAbi, functionName: 'decimals', ...at }),
    client.readContract({ address: feed, abi: feedAbi, functionName: 'description', ...at }),
    client.readContract({ address: feed, abi: feedAbi, functionName: 'latestRoundData', ...at }),
  ]);
  const scale = 10 ** decimals;
  const toRound = (roundId: bigint, answer: bigint, updatedAt: bigint): PriceRound | undefined =>
    answer > 0n && updatedAt > 0n
      ? { roundId, updatedAt: Number(updatedAt), price: Number(answer) / scale }
      : undefined;

  const collected: PriceRound[] = [];
  const first = toRound(latest[0], latest[1], latest[3]);
  if (first) collected.push(first);

  let next = latest[0] - 1n;
  const phaseStart = latest[0] - (latest[0] & PHASE_MASK);
  while (next > phaseStart && (collected.at(-1)?.updatedAt ?? Infinity) >= sinceTime) {
    const ids: bigint[] = [];
    for (let id = next; id > phaseStart && ids.length < BATCH; id -= 1n) ids.push(id);
    next = (ids.at(-1) ?? phaseStart) - 1n;
    const results = await client.multicall({
      contracts: ids.map((id) => ({ address: feed, abi: feedAbi, functionName: 'getRoundData' as const, args: [id] })),
      allowFailure: true,
      ...at,
    });
    for (const [index, result] of results.entries()) {
      const id = ids[index];
      if (result.status !== 'success' || id === undefined) continue;
      const [, answer, , updatedAt] = result.result as readonly [bigint, bigint, bigint, bigint, bigint];
      const round = toRound(id, answer, updatedAt);
      if (round) collected.push(round);
      if (round && round.updatedAt < sinceTime) break;
    }
  }

  const ascending = collected.sort((a, b) => a.updatedAt - b.updatedAt);
  const firstInside = ascending.findIndex((round) => round.updatedAt >= sinceTime);
  const start = firstInside > 0 ? firstInside - 1 : Math.max(0, firstInside);
  const rounds = ascending.slice(start).filter((round) => round.updatedAt <= untilTime);
  return { description, decimals, readAtBlock, rounds };
}

/**
 * Prices on a regular grid ending at `end`: each tick takes the latest round published at or before it (a feed's
 * answer stands until the next round). Throws when the rounds do not reach back to the first tick.
 */
export function resampleRounds(
  rounds: readonly PriceRound[],
  options: { end: number; tickHours: number; points: number },
): number[] {
  const { end, tickHours, points } = options;
  const step = tickHours * 3600;
  const firstTick = end - (points - 1) * step;
  if (!rounds.length || (rounds[0]?.updatedAt ?? Infinity) > firstTick) {
    throw new Error(`Price history does not reach back to ${new Date(firstTick * 1000).toISOString()}`);
  }
  const closes: number[] = [];
  let cursor = 0;
  for (let tick = 0; tick < points; tick += 1) {
    const time = firstTick + tick * step;
    while ((rounds[cursor + 1]?.updatedAt ?? Infinity) <= time) cursor += 1;
    const round = rounds[cursor];
    if (!round) throw new Error('Price history is empty');
    closes.push(Math.round(round.price * 100) / 100);
  }
  return closes;
}
