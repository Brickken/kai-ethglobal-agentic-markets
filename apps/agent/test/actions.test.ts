import { describe, expect, it } from 'vitest';
import { encodeErrorResult, getAddress, slice, type Hex } from 'viem';
import { agentExecutorAbi, agentMandateAbi, kaiVaultAbi } from '@kai/shared';
import { erc20Words, prepareApprove, prepareTransfer } from '../src/actions/erc20.ts';
import { exactInputSingleWords, prepareExactInputSingle } from '../src/actions/uniswapV3.ts';
import { decodeRevertData } from '../src/chain/revert.ts';

const token = getAddress('0x1111111111111111111111111111111111111111');
const other = getAddress('0x2222222222222222222222222222222222222222');
const router = getAddress('0x3333333333333333333333333333333333333333');

/** The calldata word at an index after the selector, as the RAMS constraint check reads it. */
const word = (data: Hex, index: number) => slice(data, 4 + index * 32, 4 + (index + 1) * 32);
const asWord = (address: string) => `0x${address.slice(2).toLowerCase().padStart(64, '0')}`;

describe('action builders', () => {
  it('puts the transfer recipient and amount at the word indexes mandates constrain', () => {
    const call = prepareTransfer({ token, to: other, amount: 1000n });
    expect(call.target).toBe(token);
    expect(word(call.data, erc20Words.transfer.to)).toBe(asWord(other));
    expect(BigInt(word(call.data, erc20Words.transfer.amount))).toBe(1000n);
    expect(call.flows).toEqual([{ asset: token, direction: 'OUTFLOW', amount: 1000n }]);
  });

  it('gives approvals no flows', () => {
    expect(prepareApprove({ token, spender: router, amount: 5n }).flows).toEqual([]);
  });

  it('encodes exactInputSingle as static words', () => {
    const call = prepareExactInputSingle({
      router,
      tokenIn: token,
      tokenOut: other,
      fee: 3000,
      recipient: other,
      amountIn: 10n,
      amountOutMinimum: 9n,
    });
    expect(call.target).toBe(router);
    expect(word(call.data, exactInputSingleWords.tokenIn)).toBe(asWord(token));
    expect(word(call.data, exactInputSingleWords.tokenOut)).toBe(asWord(other));
    expect(word(call.data, exactInputSingleWords.recipient)).toBe(asWord(other));
    expect(BigInt(word(call.data, exactInputSingleWords.amountIn))).toBe(10n);
    expect(call.flows.map((flow) => flow.direction)).toEqual(['OUTFLOW', 'INFLOW']);
  });
});

describe('decodeRevertData', () => {
  it('maps executor and registry errors to mandate reasons', () => {
    const cannotExecute = encodeErrorResult({
      abi: agentExecutorAbi,
      errorName: 'CannotExecute',
      args: [other, token, '0xa9059cbb', 8],
    });
    const blocked = encodeErrorResult({ abi: agentMandateAbi, errorName: 'MandateBlocked', args: [10] });
    expect(decodeRevertData(cannotExecute)).toBe('CONSTRAINT_FAILED');
    expect(decodeRevertData(blocked)).toBe('OVER_TX_CAP');
    expect(decodeRevertData('0xdeadbeef')).toBe('UNKNOWN_REVERT');
  });

  it('decodes KaiVault fee and owner revert errors', () => {
    const overCap = encodeErrorResult({ abi: kaiVaultAbi, errorName: 'FeeOverCap', args: [200n, 100n] });
    const overBudget = encodeErrorResult({ abi: kaiVaultAbi, errorName: 'FeeOverBudget', args: [300n, 250n] });
    const notOwner = encodeErrorResult({ abi: kaiVaultAbi, errorName: 'NotOwner' });
    const ownerCallFailed = encodeErrorResult({ abi: kaiVaultAbi, errorName: 'OwnerCallFailed', args: ['0x1234'] });
    expect(decodeRevertData(overCap)).toBe('FEE_OVER_CAP');
    expect(decodeRevertData(overBudget)).toBe('FEE_OVER_BUDGET');
    expect(decodeRevertData(notOwner)).toBe('NOT_OWNER');
    expect(decodeRevertData(ownerCallFailed)).toBe('OWNER_CALL_FAILED');
  });
});
