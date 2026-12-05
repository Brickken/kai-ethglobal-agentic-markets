import { describe, expect, it } from 'vitest';
import { readChainlinkHistory, resampleRounds, type FeedClient, type PriceRound } from '../src/index.ts';

const feed = '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419';
const phase = 6n << 64n;
const HOUR = 3600;
/** 100 rounds, one every 30 minutes, ending at t = 1,000,000; prices 2000.00, 2001.00, ... (8 decimals). */
const rounds = Array.from({ length: 100 }, (_, index) => ({
  roundId: phase + BigInt(index + 1),
  updatedAt: 1_000_000 - (99 - index) * 1800,
  answer: BigInt(2000 + index) * 10n ** 8n,
}));
const byId = new Map(rounds.map((round) => [round.roundId, round]));
const asTuple = (round: (typeof rounds)[number]) =>
  [round.roundId, round.answer, BigInt(round.updatedAt), BigInt(round.updatedAt), round.roundId] as const;

function fakeFeed() {
  let multicalls = 0;
  const client = {
    getBlockNumber: async () => 500n,
    readContract: async ({ functionName }: { functionName: string }) => {
      if (functionName === 'decimals') return 8;
      if (functionName === 'description') return 'ETH / USD';
      return asTuple(rounds.at(-1)!);
    },
    multicall: async ({ contracts }: { contracts: { args: [bigint] }[] }) => {
      multicalls += 1;
      return contracts.map(({ args: [id] }) => {
        const round = byId.get(id);
        return round
          ? { status: 'success', result: asTuple(round) }
          : { status: 'failure', error: new Error('no round') };
      });
    },
  };
  return { client: client as unknown as FeedClient, calls: () => multicalls };
}

describe('Chainlink history', () => {
  it('reads the rounds covering the window, keeping the one just before it', async () => {
    const { client } = fakeFeed();
    const sinceTime = 1_000_000 - 10 * HOUR;
    const history = await readChainlinkHistory(client, { feed, sinceTime, untilTime: 1_000_000 - 2 * HOUR });
    expect(history.description).toBe('ETH / USD');
    expect(history.readAtBlock).toBe(500n);
    const first = history.rounds[0]!;
    expect(first.updatedAt).toBeLessThanOrEqual(sinceTime);
    expect(history.rounds[1]!.updatedAt).toBeGreaterThanOrEqual(sinceTime);
    expect(history.rounds.at(-1)!.updatedAt).toBe(1_000_000 - 2 * HOUR);
    expect(history.rounds.at(-1)!.price).toBe(2095);
  });

  it('stops at the start of the phase', async () => {
    const { client, calls } = fakeFeed();
    const history = await readChainlinkHistory(client, { feed, sinceTime: 0, untilTime: 1_000_000 });
    expect(history.rounds).toHaveLength(100);
    expect(calls()).toBe(1);
  });
});

describe('resampling', () => {
  const series: PriceRound[] = [
    { roundId: 1n, updatedAt: 0, price: 100 },
    { roundId: 2n, updatedAt: 5400, price: 110 },
    { roundId: 3n, updatedAt: 9000, price: 120 },
  ];

  it('holds each round until the next one', () => {
    expect(resampleRounds(series, { end: 4 * HOUR, tickHours: 1, points: 5 })).toEqual([100, 100, 110, 120, 120]);
  });

  it('refuses a grid that starts before the first round', () => {
    expect(() => resampleRounds(series, { end: 4 * HOUR, tickHours: 1, points: 6 })).toThrow('does not reach back');
  });
});
