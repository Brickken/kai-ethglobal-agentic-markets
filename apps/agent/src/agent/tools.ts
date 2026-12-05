import { betaZodTool } from '@anthropic-ai/sdk/helpers/beta/zod';
import type { BetaRunnableTool } from '@anthropic-ai/sdk/lib/tools/BetaRunnableTool';
import { formatUnits, getAddress, isAddress, maxUint256, type Address } from 'viem';
import { z } from 'zod';
import {
  mandateReasonDescriptions,
  mandateReasons,
  NO_MANDATE_EXPIRY,
  UNLIMITED_CAPACITY,
  type MandateReason,
} from '@kai/shared';
import { prepareApprove, prepareTransfer } from '../actions/erc20.ts';
import type { PreparedCall } from '../actions/types.ts';
import { minimumOutput, prepareExactInputSingle } from '../actions/uniswapV3.ts';
import type { ExecutionResult, ExecutionService } from '../chain/execution.ts';
import type { MandateService } from '../chain/mandate.ts';
import type { TokenService } from '../chain/tokens.ts';
import type { EventBus } from '../events/bus.ts';
import { errorMessage, toJson } from '../json.ts';
import { checkTreasuryTransfer, type TreasuryTransferConfig } from './skills/treasuryTransfer.ts';
import { checkUniswapSwap, type UniswapSwapConfig } from './skills/uniswapSwap.ts';

export interface ToolDeps {
  chainId: number;
  agent: Address;
  principal: Address;
  /** The account that holds the funds and runs the calls: the principal's EOA, or its StandaloneExecutor. */
  executor: Address;
  mandate: MandateService;
  execution: ExecutionService;
  tokens: TokenService;
  bus: EventBus;
  treasuryTransfer?: TreasuryTransferConfig | undefined;
  uniswapV3SwapRouter?: Address | undefined;
  /** Uniswap Swap skill: the only swap the agent may make, quoted by `quoteSwap`. */
  uniswapSwap?: UniswapSwapConfig | undefined;
  quoteSwap?:
    ((params: { tokenIn: Address; tokenOut: Address; fee: number; amountIn: bigint }) => Promise<bigint>) | undefined;
  /** Forecast outlook for the swap pair (committed snapshots vs the live pool price), when snapshots exist. */
  forecastOutlook?: (() => Promise<unknown>) | undefined;
}

const amountSchema = z
  .string()
  .regex(/^\d+(\.\d+)?$/, 'A non-negative decimal amount in token units, for example "250.5"')
  .describe('Amount in token units, for example "250.5"');

const positiveAmountSchema = amountSchema
  .refine((value) => /[1-9]/.test(value), 'Amount must be greater than zero')
  .describe('Positive amount in token units, for example "250.5"');

const tokenSchema = z.string().describe('Token symbol (for example "kUSDC") or token address');

/** Accepts an address in any letter case: the model does not always reproduce EIP-55 checksums. */
function addressOf(value: string): Address {
  if (!isAddress(value, { strict: false })) {
    throw new Error(`"${value}" is not a valid address`);
  }
  return getAddress(value.toLowerCase());
}

function describeReason(reason: string): string {
  return (mandateReasons as readonly string[]).includes(reason)
    ? `${reason}: ${mandateReasonDescriptions[reason as MandateReason]}`
    : reason;
}

function describeResult(call: PreparedCall, result: ExecutionResult): string {
  if (result.status === 'executed') {
    return toJson({
      status: 'EXECUTED',
      action: call.description,
      txHash: result.hash,
      block: result.blockNumber,
      ...(result.explorerUrl ? { explorerUrl: result.explorerUrl } : {}),
      ...(result.amountFormatted !== undefined ? { amount: result.amountFormatted } : {}),
      ...(result.perTransactionCapFormatted !== undefined
        ? { perTransactionCap: result.perTransactionCapFormatted }
        : {}),
      ...(result.treasuryBalanceFormatted !== undefined ? { treasuryBalance: result.treasuryBalanceFormatted } : {}),
    });
  }
  if (result.status === 'pending') {
    return toJson({
      status: 'PENDING',
      txHash: result.hash,
      instruction: 'A transaction is awaiting reconciliation. Stop sending calls and report its hash.',
    });
  }
  if (result.status === 'reconciled') {
    return toJson({
      status: 'RECONCILED',
      txHash: result.hash,
      receiptStatus: result.receiptStatus,
      ...(result.reason ? { reason: describeReason(result.reason) } : {}),
      ...(result.reasonSource ? { reasonSource: result.reasonSource } : {}),
      ...(result.treasuryBalanceFormatted !== undefined ? { treasuryBalance: result.treasuryBalanceFormatted } : {}),
      instruction: 'The previous transaction was reconciled. This request sent no new transaction.',
    });
  }
  return toJson({
    status: 'BLOCKED',
    stage: result.stage,
    reason: describeReason(result.reason),
    reasonSource: result.reasonSource,
    action: call.description,
    txHash: result.hash,
    ...(result.explorerUrl ? { explorerUrl: result.explorerUrl } : {}),
    ...(result.amountFormatted !== undefined ? { amount: result.amountFormatted } : {}),
    ...(result.perTransactionCapFormatted !== undefined
      ? { perTransactionCap: result.perTransactionCapFormatted }
      : {}),
    ...(result.treasuryBalanceFormatted !== undefined ? { treasuryBalance: result.treasuryBalanceFormatted } : {}),
    instruction: 'The call was blocked. Resolve the cause before trying again.',
  });
}

/** The agent's tools for one run. Each call is published as a tool_called event. */
export function createKaiTools(deps: ToolDeps, runId: string): BetaRunnableTool[] {
  const tracked = <Input>(name: string, run: (input: Input) => Promise<string>) => {
    return async (input: Input): Promise<string> => {
      deps.bus.publish({ kind: 'tool_called', runId, chainId: deps.chainId, tool: name, input });
      try {
        return await run(input);
      } catch (error) {
        return `ERROR: ${errorMessage(error)}`;
      }
    };
  };
  const execute = async (call: PreparedCall) =>
    describeResult(
      call,
      await deps.execution.execute(call, { principal: deps.principal, executor: deps.executor, runId }),
    );

  const tools: BetaRunnableTool[] = [
    betaZodTool({
      name: 'get_mandate',
      description:
        'Read the ERC-8226 mandate the principal granted this agent for one target contract (a token or a venue): ' +
        'enabled actions, parameter constraints, spending limits and their token bucket, validity, ' +
        'freeze and revoke status.',
      inputSchema: z.object({ target: z.string().describe('Token symbol, or the address of the target contract') }),
      run: tracked('get_mandate', async ({ target }) => {
        const address = deps.tokens.resolve(target);
        if (deps.treasuryTransfer) checkTreasuryTransfer(deps.treasuryTransfer, address);
        const view = await deps.mandate.getMandate({ agent: deps.agent, principal: deps.principal, target: address });
        const limits = await Promise.all(
          view.limits.map(async (limit) => {
            const info = await deps.tokens.info(limit.asset);
            const units = (value: bigint) => formatUnits(value, info.decimals);
            const unlimited = limit.capacity === UNLIMITED_CAPACITY;
            return {
              asset: `${info.symbol} (${limit.asset})`,
              direction: limit.direction,
              maxPerTransaction: limit.maxTransactionValue === maxUint256 ? null : units(limit.maxTransactionValue),
              maxCumulative: limit.maxCumulativeValue === maxUint256 ? null : units(limit.maxCumulativeValue),
              usedSoFar: units(limit.cumulativeUsed),
              capacity: unlimited ? null : units(limit.capacity),
              available: unlimited ? null : units(limit.available),
              refillAmount: units(limit.refillAmount),
              refillPeriod: limit.refillPeriod,
            };
          }),
        );
        const validUntil = view.validUntil === NO_MANDATE_EXPIRY ? null : view.validUntil;
        const expiry = validUntil === null ? null : new Date(validUntil * 1000);
        const validUntilIso = expiry && Number.isFinite(expiry.getTime()) ? expiry.toISOString() : null;
        return toJson({ ...view, limits, validUntil, validUntilIso });
      }),
    }),
    betaZodTool({
      name: 'get_balances',
      description: "Read the executor account's balance of every known token: the funds the agent can act on.",
      inputSchema: z.object({}),
      run: tracked('get_balances', async () => {
        const tokens = deps.treasuryTransfer
          ? [deps.treasuryTransfer.token]
          : deps.uniswapSwap
            ? [deps.uniswapSwap.tokenIn, deps.uniswapSwap.tokenOut]
            : Object.values(deps.tokens.known);
        const balances = await Promise.all(
          tokens.map(async (token) => ({
            token,
            balance: await deps.tokens.format(token, await deps.tokens.balanceOf(token, deps.executor)),
          })),
        );
        return toJson(balances);
      }),
    }),
    betaZodTool({
      name: 'transfer_token',
      description: "Transfer an ERC-20 token from the principal's account, through the mandate.",
      inputSchema: z.object({
        token: tokenSchema,
        to: z.string().describe('Recipient address'),
        amount: positiveAmountSchema,
      }),
      run: tracked('transfer_token', async ({ token, to, amount }) => {
        const address = deps.tokens.resolve(token);
        const recipient = addressOf(to);
        if (deps.treasuryTransfer) checkTreasuryTransfer(deps.treasuryTransfer, address, recipient);
        const base = await deps.tokens.toBaseUnits(address, amount);
        if (base <= 0n) {
          throw new Error('Transfer amount must be greater than zero.');
        }
        return execute(prepareTransfer({ token: address, to: recipient, amount: base }));
      }),
    }),
  ];

  if (deps.treasuryTransfer) return tools;

  const swap = deps.uniswapSwap;
  if (swap) {
    const quote = deps.quoteSwap;
    if (!quote) throw new Error('The Uniswap Swap skill needs a quote function.');
    const outlook = deps.forecastOutlook;
    return [
      ...tools.filter((tool) => tool.name !== 'transfer_token'),
      ...(outlook
        ? [
            betaZodTool({
              name: 'get_forecast',
              description:
                'Read the committed ETH/USD forecasts (TimesFM 2.5 and a baseline, built from real Chainlink rounds) ' +
                'and where the live Uniswap pool price sits in their p10-p50-p90 band right now. Forecasts are ' +
                'scenario inputs, not advice: the mandate still decides what may be swapped.',
              inputSchema: z.object({}),
              run: tracked('get_forecast', async () =>
                toJson({
                  ...((await outlook()) as object),
                  note: 'Use the band to size swaps; never exceed the swap mandate.',
                }),
              ),
            }),
          ]
        : []),
      betaZodTool({
        name: 'swap_exact_input',
        description:
          'Swap an exact amount of the sell token for the buy token on Uniswap v3 (SwapRouter02 exactInputSingle), ' +
          'through the swap mandate. The tool quotes the pool and sets the minimum output; the output goes to the ' +
          'executor account.',
        inputSchema: z.object({ tokenIn: tokenSchema, tokenOut: tokenSchema, amountIn: positiveAmountSchema }),
        run: tracked('swap_exact_input', async ({ tokenIn, tokenOut, amountIn }) => {
          const tokenInAddress = deps.tokens.resolve(tokenIn);
          const tokenOutAddress = deps.tokens.resolve(tokenOut);
          checkUniswapSwap(swap, tokenInAddress, tokenOutAddress);
          const baseIn = await deps.tokens.toBaseUnits(tokenInAddress, amountIn);
          if (baseIn <= 0n) throw new Error('Swap amountIn must be greater than zero.');
          const quoted = await quote({
            tokenIn: tokenInAddress,
            tokenOut: tokenOutAddress,
            fee: swap.fee,
            amountIn: baseIn,
          });
          return execute(
            prepareExactInputSingle({
              router: swap.router,
              tokenIn: tokenInAddress,
              tokenOut: tokenOutAddress,
              fee: swap.fee,
              recipient: deps.executor,
              amountIn: baseIn,
              amountOutMinimum: minimumOutput(quoted, swap.slippageBps),
            }),
          );
        }),
      }),
    ];
  }

  tools.push(
    betaZodTool({
      name: 'approve_token',
      description: "Approve a spender (such as a DEX router) to use the principal's tokens, through the mandate.",
      inputSchema: z.object({
        token: tokenSchema,
        spender: z.string().describe('Spender address'),
        amount: amountSchema,
      }),
      run: tracked('approve_token', async ({ token, spender, amount }) => {
        const address = deps.tokens.resolve(token);
        const base = await deps.tokens.toBaseUnits(address, amount);
        return execute(prepareApprove({ token: address, spender: addressOf(spender), amount: base }));
      }),
    }),
  );

  const router = deps.uniswapV3SwapRouter;
  if (router) {
    tools.push(
      betaZodTool({
        name: 'swap_exact_input',
        description:
          'Swap an exact amount of one token for another on Uniswap v3 (SwapRouter02 exactInputSingle), through ' +
          'the mandate. The output goes to the executor account. The router needs an approval first.',
        inputSchema: z.object({
          tokenIn: tokenSchema,
          tokenOut: tokenSchema,
          amountIn: positiveAmountSchema,
          minAmountOut: amountSchema.describe('Minimum output in token units (slippage protection)'),
          feeTier: z
            .union([z.literal(500), z.literal(3000), z.literal(10000)])
            .describe('Pool fee in hundredths of a bip'),
        }),
        run: tracked('swap_exact_input', async ({ tokenIn, tokenOut, amountIn, minAmountOut, feeTier }) => {
          const tokenInAddress = deps.tokens.resolve(tokenIn);
          const tokenOutAddress = deps.tokens.resolve(tokenOut);
          if (tokenInAddress === tokenOutAddress) {
            throw new Error('tokenIn and tokenOut must be different tokens.');
          }
          const baseIn = await deps.tokens.toBaseUnits(tokenInAddress, amountIn);
          if (baseIn <= 0n) {
            throw new Error('Swap amountIn must be greater than zero.');
          }
          return execute(
            prepareExactInputSingle({
              router,
              tokenIn: tokenInAddress,
              tokenOut: tokenOutAddress,
              fee: feeTier,
              recipient: deps.executor,
              amountIn: baseIn,
              amountOutMinimum: await deps.tokens.toBaseUnits(tokenOutAddress, minAmountOut),
            }),
          );
        }),
      }),
    );
  }
  return tools;
}
