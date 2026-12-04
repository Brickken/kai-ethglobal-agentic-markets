import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mandateReasons } from '@kai/shared';
import {
  createPublicClient,
  decodeAbiParameters,
  encodeAbiParameters,
  http,
  maxUint256,
  parseAbiParameters,
  type Hex,
} from 'viem';
import { z } from 'zod';
import type { TransferPreview } from './request.ts';

const exec = promisify(execFile);
const inputAbi = parseAbiParameters(
  '(address allowedRecipient, uint256 initialBalance, (uint48 validForSeconds, uint256 maxPerTransaction, uint256 maxCumulative, uint256 capacity, uint256 available, uint256 refillAmount, uint48 refillPeriod) limits, (uint48 afterSeconds, address recipient, uint256 amount)[] steps) request',
);
const resultAbi = parseAbiParameters(
  '(uint8 reason, uint256 available, uint256 cumulativeUsed, uint256 balance)[] results',
);
const forgeResult = z.object({
  returns: z.object({ '0': z.object({ value: z.string().regex(/^0x(?:[\da-f]{2})+$/i) }) }),
});

export interface ReplayOptions {
  contractsDir: string;
  ethereumRpcUrl?: string;
}

export class TransferReplayError extends Error {
  constructor(
    readonly phase: 'fork' | 'forge',
    cause?: unknown,
  ) {
    super(`Transfer preview failed during ${phase}.`, { cause });
  }
}

async function ethereumFork(url: string) {
  const client = createPublicClient({ transport: http(url, { retryCount: 0, timeout: 5000 }) });
  const chainId = await client.getChainId();
  if (chainId !== 1 && chainId !== 11155111) {
    throw new Error('The preview fork RPC must be Ethereum mainnet or Sepolia.');
  }
  return { chainId, blockNumber: (await client.getBlockNumber()).toString() };
}

export async function replayTransfers(preview: TransferPreview, options: ReplayOptions) {
  const fork = options.ethereumRpcUrl
    ? await ethereumFork(options.ethereumRpcUrl).catch((cause: unknown) => {
        throw new TransferReplayError('fork', cause);
      })
    : undefined;
  const { limits } = preview;
  const data = encodeAbiParameters(inputAbi, [
    {
      allowedRecipient: preview.allowedRecipient,
      initialBalance: preview.initialBalance,
      limits: {
        validForSeconds: limits.validForSeconds,
        maxPerTransaction: limits.maxPerTransaction ?? maxUint256,
        maxCumulative: limits.maxCumulative ?? maxUint256,
        capacity: limits.bucket?.capacity ?? maxUint256,
        available: limits.bucket?.available ?? 0n,
        refillAmount: limits.bucket?.refillAmount ?? 0n,
        refillPeriod: limits.bucket?.refillPeriod ?? 0,
      },
      steps: preview.steps,
    },
  ]);
  const { stdout } = await exec(
    'forge',
    [
      'script',
      'script/ReplayTransfers.s.sol:ReplayTransfers',
      '--sig',
      'run(bytes)',
      data,
      '--json',
      ...(fork ? ['--rpc-url', 'kai_preview', '--fork-block-number', fork.blockNumber, '--no-storage-caching'] : []),
    ],
    {
      cwd: options.contractsDir,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        ...(options.ethereumRpcUrl
          ? { FOUNDRY_RPC_ENDPOINTS: `{kai_preview=${JSON.stringify(options.ethereumRpcUrl)}}` }
          : {}),
      },
      timeout: 45_000,
      maxBuffer: 1024 * 1024,
    },
  ).catch((cause: unknown) => {
    throw new TransferReplayError('forge', cause);
  });
  const { returns } = forgeResult.parse(JSON.parse(stdout));
  const [results] = decodeAbiParameters(resultAbi, returns['0'].value as Hex);
  if (results.length !== preview.steps.length) throw new Error('Forge returned an incomplete transfer timeline.');
  const steps = results.map((result, index) => {
    const intent = preview.steps[index]!;
    const reason = result.reason === 255 ? 'INSUFFICIENT_BALANCE' : mandateReasons[result.reason];
    if (!reason) throw new Error('Forge returned an unknown mandate result.');
    return {
      afterSeconds: intent.afterSeconds,
      recipient: intent.recipient,
      amount: intent.amount.toString(),
      status: reason === 'OK' ? ('executed' as const) : ('blocked' as const),
      reason,
      available: limits.bucket ? result.available.toString() : null,
      cumulativeUsed: result.cumulativeUsed.toString(),
      balance: result.balance.toString(),
    };
  });
  return { source: 'sim' as const, goal: preview.goal, fork: fork ?? null, steps };
}

export type TransferTimeline = Awaited<ReturnType<typeof replayTransfers>>;
