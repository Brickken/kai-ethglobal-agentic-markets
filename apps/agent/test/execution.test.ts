import { describe, expect, it, vi } from 'vitest';
import {
  ContractFunctionRevertedError,
  encodeErrorResult,
  encodeFunctionData,
  getAddress,
  keccak256,
  parseUnits,
  type Address,
  type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { agentMandateAbi, standaloneExecutorAbi, txExplorerUrl } from '@kai/shared';
import { prepareTransfer } from '../src/actions/erc20.ts';
import type { PreparedCall } from '../src/actions/types.ts';
import { RunManager } from '../src/agent/runs.ts';
import type { ChainContext } from '../src/chain/clients.ts';
import { ExecutionService } from '../src/chain/execution.ts';
import type { HederaMirrorClient } from '../src/chain/hederaMirror.ts';
import type { MandateService, MandateView } from '../src/chain/mandate.ts';
import { accountExecutionAbi } from '../src/chain/revert.ts';
import type { TokenService } from '../src/chain/tokens.ts';
import { EventBus } from '../src/events/bus.ts';
import { MemoryEventStore } from '../src/events/store.ts';
import { createLogger } from '../src/logger.ts';

const AGENT = privateKeyToAccount('0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a');
const PRINCIPAL = getAddress('0x1111111111111111111111111111111111111111');
const EXECUTOR = getAddress('0x3333333333333333333333333333333333333333');
const TARGET = getAddress('0x2222222222222222222222222222222222222222');
const TREASURY = getAddress('0x000000000000000000000000000000000000dEaD');
const SIGNED: Hex = '0x1234';
const TX_HASH = keccak256(SIGNED);
const HEDERA_TX_URL = txExplorerUrl(296, TX_HASH);

const baseCall: PreparedCall = {
  target: TARGET,
  data: '0xa9059cbb000000000000000000000000000000000000000000000000000000000000dead0000000000000000000000000000000000000000000000000000000000000064',
  flows: [],
  description: 'transfer 100 to the treasury',
};

function makeHarness(options?: {
  simulateImpl?: (params: unknown) => Promise<unknown>;
  receiptStatus?: 'success' | 'reverted';
  enforcementDemo?: boolean;
  bus?: EventBus;
  tokens?: TokenService;
  mandateView?: MandateView;
  mirrorNode?: Pick<HederaMirrorClient, 'getContractRevertData'>;
  getTransactionImpl?: (params: { hash: Hex }) => Promise<{ from: Address; to: Address; input: Hex }>;
}) {
  const simulateContract = vi.fn(options?.simulateImpl ?? (async () => ({ result: '0x' })));
  const prepareTransactionRequest = vi.fn(async () => ({}));
  const signTransaction = vi.fn(async () => SIGNED);
  const sendRawTransaction = vi.fn(async () => TX_HASH);
  const getTransactionReceipt = vi.fn(async () => ({
    status: options?.receiptStatus ?? 'success',
    blockNumber: 42n,
  }));
  const waitForTransactionReceipt = vi.fn(async () => ({
    blockNumber: 42n,
    status: options?.receiptStatus ?? 'success',
  }));
  const getTransaction = options?.getTransactionImpl ? vi.fn(options.getTransactionImpl) : undefined;
  const canExecute = vi.fn(async () => ({ ok: true, reason: 'OK' as const }));
  const getMandate = options?.mandateView ? vi.fn(async () => options.mandateView!) : undefined;
  const bus = options?.bus ?? new EventBus();
  const chain = {
    chainId: 296,
    agent: AGENT,
    publicClient: {
      simulateContract,
      waitForTransactionReceipt,
      getTransactionReceipt,
      ...(getTransaction ? { getTransaction } : {}),
    },
    walletClient: { prepareTransactionRequest, signTransaction, sendRawTransaction },
  } as unknown as ChainContext;
  const mandate = { canExecute, ...(getMandate ? { getMandate } : {}) } as unknown as MandateService;
  const service = new ExecutionService({
    chain,
    mandate,
    bus,
    logger: createLogger('silent'),
    enforcementDemo: options?.enforcementDemo ?? false,
    tokens: options?.tokens,
    mirrorNode: options?.mirrorNode,
    revertLookupOptions: { retries: 0, retryDelayMs: 0 },
  });
  return {
    service,
    bus,
    simulateContract,
    prepareTransactionRequest,
    sendRawTransaction,
    canExecute,
    waitForTransactionReceipt,
    getTransactionReceipt,
  };
}

function makeTransferMandateView(perTxCapTokens: string, decimals = 8): MandateView {
  return {
    exists: true,
    agent: AGENT.address,
    principal: PRINCIPAL,
    target: TARGET,
    validFrom: 0,
    validUntil: 2_000_000_000,
    revoked: false,
    agentFrozen: false,
    principalFrozen: false,
    actions: [],
    limits: [
      {
        asset: TARGET,
        direction: 'OUTFLOW',
        maxTransactionValue: parseUnits(perTxCapTokens, decimals),
        maxCumulativeValue: parseUnits('5000', decimals),
        cumulativeUsed: 0n,
        capacity: 2n ** 256n - 1n,
        available: 0n,
        refillAmount: 0n,
        refillPeriod: 0,
      },
    ],
  };
}

describe('ExecutionService', () => {
  it("checks the principal's mandate and calls execute on the executor", async () => {
    const { service, simulateContract, prepareTransactionRequest, sendRawTransaction, canExecute } = makeHarness();
    const result = await service.execute(baseCall, { principal: PRINCIPAL, executor: EXECUTOR, runId: 'r1' });
    expect(result).toMatchObject({ status: 'executed', hash: TX_HASH, blockNumber: '42', explorerUrl: HEDERA_TX_URL });
    expect(canExecute).toHaveBeenCalledWith(expect.objectContaining({ principal: PRINCIPAL, target: TARGET }));
    expect(simulateContract).toHaveBeenCalledWith(
      expect.objectContaining({ address: EXECUTOR, functionName: 'execute', args: [TARGET, baseCall.data] }),
    );
    expect(prepareTransactionRequest).toHaveBeenCalledWith(
      expect.objectContaining({ to: EXECUTOR, data: expect.stringMatching(/^0x/) }),
    );
    expect(sendRawTransaction).toHaveBeenCalledWith({ serializedTransaction: SIGNED });
  });

  it('decodes a CannotExecute simulation revert as a blocked event with simulation reasonSource', async () => {
    const raw = encodeErrorResult({
      abi: standaloneExecutorAbi,
      errorName: 'CannotExecute',
      args: [AGENT.address, TARGET, '0xa9059cbb', 8],
    });
    const { service, bus } = makeHarness({
      simulateImpl: async () => {
        throw new ContractFunctionRevertedError({ abi: standaloneExecutorAbi, data: raw, functionName: 'execute' });
      },
    });
    const result = await service.execute(baseCall, { principal: PRINCIPAL, executor: EXECUTOR, runId: 'r2' });
    expect(result).toEqual({
      status: 'blocked',
      stage: 'simulation',
      reason: 'CONSTRAINT_FAILED',
      reasonSource: 'simulation',
      hash: undefined,
    });
    expect(bus.history({ runId: 'r2' }).at(-1)).toMatchObject({
      kind: 'tx_blocked',
      stage: 'simulation',
      reason: 'CONSTRAINT_FAILED',
      reasonSource: 'simulation',
    });
  });

  it('prefers original on-chain contract revert data from Hedera Mirror Node over parent-block replay', async () => {
    const raw = encodeErrorResult({ abi: agentMandateAbi, errorName: 'MandateBlocked', args: [10] });
    const getContractRevertData = vi.fn(async () => ({ rawRevertData: raw, result: 'CONTRACT_REVERT_EXECUTED' }));
    const tokens = {
      info: vi.fn(async () => ({ address: TARGET, symbol: 'hDEMO', decimals: 8 })),
      balanceOf: vi.fn(async () => parseUnits('100', 8)),
    } as unknown as TokenService;
    const { service, bus, simulateContract } = makeHarness({
      enforcementDemo: true,
      receiptStatus: 'reverted',
      tokens,
      mandateView: makeTransferMandateView('1000', 8),
      mirrorNode: { getContractRevertData },
    });

    const overCapCall = prepareTransfer({ token: TARGET, to: TREASURY, amount: parseUnits('1500', 8) });
    const result = await service.execute(overCapCall, { principal: PRINCIPAL, executor: EXECUTOR, runId: 'r-hedera' });

    expect(getContractRevertData).toHaveBeenCalledWith(TX_HASH, { retries: 0, retryDelayMs: 0 });
    expect(simulateContract).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      status: 'blocked',
      stage: 'onchain',
      reason: 'OVER_TX_CAP',
      reasonSource: 'onchain_revert_data',
      rawRevertData: raw,
      hash: TX_HASH,
      explorerUrl: HEDERA_TX_URL,
      tokenSymbol: 'hDEMO',
      tokenDecimals: 8,
      amount: parseUnits('1500', 8).toString(),
      amountFormatted: '1500',
      perTransactionCap: parseUnits('1000', 8).toString(),
      perTransactionCapFormatted: '1000',
      treasuryBalance: parseUnits('100', 8).toString(),
      treasuryBalanceFormatted: '100',
    });
    expect(bus.history({ runId: 'r-hedera' }).at(-1)).toMatchObject({
      kind: 'tx_blocked',
      stage: 'onchain',
      reason: 'OVER_TX_CAP',
      reasonSource: 'onchain_revert_data',
      rawRevertData: raw,
      explorerUrl: HEDERA_TX_URL,
      amountFormatted: '1500',
      perTransactionCapFormatted: '1000',
      treasuryBalanceFormatted: '100',
    });
  });

  it('labels parent-block replay explanations when original contract revert data is unavailable', async () => {
    const raw = encodeErrorResult({ abi: agentMandateAbi, errorName: 'MandateBlocked', args: [10] });
    const { service, simulateContract } = makeHarness({
      enforcementDemo: true,
      receiptStatus: 'reverted',
      simulateImpl: async () => {
        throw new ContractFunctionRevertedError({ abi: agentMandateAbi, data: raw, functionName: 'recordExecution' });
      },
    });
    const result = await service.execute(baseCall, { principal: PRINCIPAL, executor: EXECUTOR, runId: 'r3' });
    expect(result).toEqual({
      status: 'blocked',
      stage: 'onchain',
      reason: 'OVER_TX_CAP',
      reasonSource: 'parent_block_replay',
      hash: TX_HASH,
      explorerUrl: HEDERA_TX_URL,
    });
    expect(simulateContract).toHaveBeenCalledWith(
      expect.objectContaining({ address: EXECUTOR, functionName: 'execute', blockNumber: 41n }),
    );
  });

  it('falls back to receipt_status REVERTED instead of fabricating OVER_TX_CAP when replay succeeds', async () => {
    const { service, bus } = makeHarness({
      enforcementDemo: true,
      receiptStatus: 'reverted',
      mirrorNode: { getContractRevertData: vi.fn(async () => undefined) },
      simulateImpl: async () => ({ result: '0x' }),
    });
    const result = await service.execute(baseCall, { principal: PRINCIPAL, executor: EXECUTOR, runId: 'r-generic' });
    expect(result).toMatchObject({
      status: 'blocked',
      stage: 'onchain',
      reason: 'REVERTED',
      reasonSource: 'receipt_status',
      hash: TX_HASH,
    });
    expect(bus.history({ runId: 'r-generic' }).at(-1)).toMatchObject({
      kind: 'tx_blocked',
      reason: 'REVERTED',
      reasonSource: 'receipt_status',
    });
  });

  it('captures amount, cap and post-tx treasury balance on executed transfers', async () => {
    const tokens = {
      info: vi.fn(async () => ({ address: TARGET, symbol: 'hDEMO', decimals: 8 })),
      balanceOf: vi.fn(async () => parseUnits('100', 8)),
    } as unknown as TokenService;
    const { service, bus } = makeHarness({
      tokens,
      mandateView: makeTransferMandateView('1000', 8),
    });
    const transferCall = prepareTransfer({ token: TARGET, to: TREASURY, amount: parseUnits('100', 8) });
    const result = await service.execute(transferCall, { principal: PRINCIPAL, executor: EXECUTOR, runId: 'r-ok' });
    expect(result).toMatchObject({
      status: 'executed',
      hash: TX_HASH,
      amountFormatted: '100',
      perTransactionCapFormatted: '1000',
      treasuryBalanceFormatted: '100',
    });
    expect(bus.history({ runId: 'r-ok' }).find((event) => event.kind === 'tx_confirmed')).toMatchObject({
      status: 'success',
      amountFormatted: '100',
      perTransactionCapFormatted: '1000',
      treasuryBalanceFormatted: '100',
      explorerUrl: HEDERA_TX_URL,
    });
  });

  it('retains the hash when submitted logging fails and reconciles it after restart without a new send', async () => {
    const store = new MemoryEventStore();
    const append = store.append.bind(store);
    vi.spyOn(store, 'append').mockImplementation((event) => {
      if (event.kind === 'tx_submitted') throw new Error('disk write failed');
      append(event);
    });
    const first = makeHarness({ bus: new EventBus(store) });
    first.waitForTransactionReceipt.mockRejectedValueOnce(new Error('receipt timeout'));
    const context = { principal: PRINCIPAL, executor: EXECUTOR, runId: 'original' };
    await expect(first.service.execute(baseCall, context)).resolves.toEqual({ status: 'pending', hash: TX_HASH });
    expect(store.load().find((event) => event.kind === 'tx_pending')).toMatchObject({ hash: TX_HASH });

    const restarted = makeHarness({ bus: new EventBus(store) });
    restarted.getTransactionReceipt.mockRejectedValueOnce(new Error('receipt still pending'));
    await expect(restarted.service.execute(baseCall, { ...context, runId: 'waiting' })).resolves.toEqual({
      status: 'pending',
      hash: TX_HASH,
    });
    await expect(restarted.service.execute(baseCall, { ...context, runId: 'retry' })).resolves.toEqual({
      status: 'reconciled',
      hash: TX_HASH,
      receiptStatus: 'success',
    });
    expect(restarted.sendRawTransaction).not.toHaveBeenCalled();
    expect(restarted.bus.history({ runId: 'original' }).at(-1)).toMatchObject({ kind: 'tx_confirmed', hash: TX_HASH });
    expect(restarted.bus.pendingTransaction(296)).toBeUndefined();
  });

  it('recovers a reverted outcome with decoded reason and treasury balance after timeout and restart', async () => {
    const store = new MemoryEventStore();
    const raw = encodeErrorResult({ abi: agentMandateAbi, errorName: 'MandateBlocked', args: [10] });
    const tokens = {
      info: vi.fn(async () => ({ address: TARGET, symbol: 'hDEMO', decimals: 8 })),
      balanceOf: vi.fn(async () => parseUnits('100', 8)),
    } as unknown as TokenService;

    const first = makeHarness({
      bus: new EventBus(store),
      enforcementDemo: true,
      tokens,
      mandateView: makeTransferMandateView('1000', 8),
    });
    first.waitForTransactionReceipt.mockRejectedValueOnce(new Error('receipt timeout'));
    const overCapCall = prepareTransfer({ token: TARGET, to: TREASURY, amount: parseUnits('1500', 8) });
    await expect(
      first.service.execute(overCapCall, { principal: PRINCIPAL, executor: EXECUTOR, runId: 'run-timeout' }),
    ).resolves.toEqual({ status: 'pending', hash: TX_HASH });

    // Simulate process restart with the same persisted store and a reverted on-chain receipt.
    const restarted = makeHarness({
      bus: new EventBus(store),
      enforcementDemo: true,
      receiptStatus: 'reverted',
      tokens,
      mirrorNode: { getContractRevertData: vi.fn(async () => ({ rawRevertData: raw })) },
    });

    await restarted.service.reconcilePending();

    expect(restarted.sendRawTransaction).not.toHaveBeenCalled();
    const events = restarted.bus.history({ runId: 'run-timeout' });
    expect(events.map((event) => event.kind)).toEqual(['tx_pending', 'tx_submitted', 'tx_confirmed', 'tx_blocked']);
    expect(events[2]).toMatchObject({
      kind: 'tx_confirmed',
      status: 'reverted',
      hash: TX_HASH,
      amountFormatted: '1500',
      perTransactionCapFormatted: '1000',
      treasuryBalanceFormatted: '100',
    });
    expect(events[3]).toMatchObject({
      kind: 'tx_blocked',
      stage: 'onchain',
      reason: 'OVER_TX_CAP',
      reasonSource: 'onchain_revert_data',
      hash: TX_HASH,
      explorerUrl: HEDERA_TX_URL,
      amountFormatted: '1500',
      perTransactionCapFormatted: '1000',
      treasuryBalanceFormatted: '100',
    });
    expect(restarted.bus.pendingTransaction(296)).toBeUndefined();
    expect(restarted.bus.unexplainedRevertedTransaction(296)).toBeUndefined();
  });

  it('recovers missing tx_blocked after a crash between tx_confirmed(reverted) and tx_blocked using parent replay', async () => {
    const store = new MemoryEventStore();
    const beforeCrash = new EventBus(store);
    const overCapCall = prepareTransfer({ token: TARGET, to: TREASURY, amount: parseUnits('1500', 8) });
    beforeCrash.publish({
      kind: 'tx_pending',
      runId: 'crash-run',
      chainId: 296,
      hash: TX_HASH,
      target: TARGET,
      action: '0xa9059cbb',
      executor: EXECUTOR,
      explorerUrl: HEDERA_TX_URL,
      token: TARGET,
      tokenSymbol: 'hDEMO',
      tokenDecimals: 8,
      recipient: TREASURY,
      amount: parseUnits('1500', 8).toString(),
      amountFormatted: '1500',
      perTransactionCap: parseUnits('1000', 8).toString(),
      perTransactionCapFormatted: '1000',
    });
    beforeCrash.publish({
      kind: 'tx_confirmed',
      runId: 'crash-run',
      chainId: 296,
      hash: TX_HASH,
      target: TARGET,
      action: '0xa9059cbb',
      blockNumber: '42',
      status: 'reverted',
      explorerUrl: HEDERA_TX_URL,
      amountFormatted: '1500',
      perTransactionCapFormatted: '1000',
      treasuryBalance: parseUnits('100', 8).toString(),
      treasuryBalanceFormatted: '100',
    });

    const raw = encodeErrorResult({ abi: agentMandateAbi, errorName: 'MandateBlocked', args: [10] });
    const executeInput = encodeFunctionData({
      abi: accountExecutionAbi,
      functionName: 'execute',
      args: [overCapCall.target, overCapCall.data],
    });
    const restarted = makeHarness({
      bus: new EventBus(store),
      getTransactionImpl: async () => ({ from: AGENT.address, to: EXECUTOR, input: executeInput }),
      simulateImpl: async () => {
        throw new ContractFunctionRevertedError({ abi: agentMandateAbi, data: raw, functionName: 'recordExecution' });
      },
    });

    await restarted.service.reconcilePending();

    expect(restarted.bus.history({ runId: 'crash-run' }).at(-1)).toMatchObject({
      kind: 'tx_blocked',
      stage: 'onchain',
      reason: 'OVER_TX_CAP',
      reasonSource: 'parent_block_replay',
      hash: TX_HASH,
      amountFormatted: '1500',
      perTransactionCapFormatted: '1000',
      treasuryBalanceFormatted: '100',
    });
  });

  it('reconciles an outstanding receipt at run admission without submitting another transaction', async () => {
    const { service, bus, sendRawTransaction, getTransactionReceipt } = makeHarness();
    bus.publish({ kind: 'tx_pending', chainId: 296, runId: 'original', hash: TX_HASH, target: TARGET, action: '0x01' });
    const run = vi.fn(async () => 'done');
    const runs = new RunManager({
      runner: { run },
      bus,
      reconcilePending: () => service.reconcilePending(),
      logger: createLogger('silent'),
      identity: { agent: AGENT.address, principal: PRINCIPAL, chainId: 296 },
    });

    const admitted = await runs.start('Run once');

    expect(getTransactionReceipt).toHaveBeenCalledWith({ hash: TX_HASH });
    expect(sendRawTransaction).not.toHaveBeenCalled();
    expect(
      bus
        .history()
        .map((event) => event.kind)
        .slice(0, 3),
    ).toEqual(['tx_pending', 'tx_confirmed', 'run_started']);
    await expect(runs.wait(admitted.id)).resolves.toMatchObject({ status: 'completed' });
  });

  it('refuses to broadcast if the pending hash cannot be persisted', async () => {
    const store = new MemoryEventStore();
    const append = store.append.bind(store);
    vi.spyOn(store, 'append').mockImplementation((event) => {
      if (event.kind === 'tx_pending') throw new Error('disk write failed');
      append(event);
    });
    const { service, sendRawTransaction } = makeHarness({ bus: new EventBus(store) });
    await expect(service.execute(baseCall, { principal: PRINCIPAL, executor: EXECUTOR })).resolves.toMatchObject({
      status: 'blocked',
      reason: 'TX_JOURNAL_UNAVAILABLE',
    });
    expect(sendRawTransaction).not.toHaveBeenCalled();
  });
});
