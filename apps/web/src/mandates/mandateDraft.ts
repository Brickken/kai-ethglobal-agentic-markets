import { actionLabel, addressWord, Check, Direction, UNLIMITED_CAPACITY } from '@kai/shared';
import { erc20Abi, getAddress, maxUint256, toFunctionSelector, toFunctionSignature, zeroAddress } from 'viem';
import { z } from 'zod';

export const transferSignature = 'transfer(address,uint256)';
const functionSchema = z.object({
  type: z.literal('function'),
  name: z.string().regex(/^[A-Za-z_$][\w$]*$/),
  stateMutability: z.enum(['pure', 'view', 'nonpayable', 'payable']),
  inputs: z.array(z.object({ name: z.string().optional(), type: z.string() }).loose()),
});

export function inspectAbi(source: string) {
  const entries = source.trim() ? z.array(z.unknown()).max(500).parse(JSON.parse(source)) : erc20Abi;
  const functions = entries.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    if (!('type' in entry) || entry.type !== 'function') return [];
    const fn = functionSchema.parse(entry);
    return [
      {
        signature: toFunctionSignature({ ...fn, outputs: [] }),
        inputs: fn.inputs,
        stateMutability: fn.stateMutability,
      },
    ];
  });
  return functions.filter((fn, index) => functions.findIndex((other) => other.signature === fn.signature) === index);
}

export function nonzeroAddress(value: string) {
  const address = getAddress(value.trim());
  if (address === zeroAddress) throw new Error('Enter a nonzero address.');
  return address;
}

function rawAmount(value: string, decimals: number) {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!match || (match[2]?.length ?? 0) > decimals) {
    throw new Error(`Enter a token amount with up to ${decimals} decimal places.`);
  }

  const amount = BigInt(match[1] + (match[2] ?? '').padEnd(decimals, '0'));
  if (amount <= BigInt(0) || amount > maxUint256) throw new Error('Enter a positive token amount within uint256.');
  return amount;
}

export interface TransferDraft {
  recipient: string;
  perTransaction: string;
  cumulative: string;
  hours: string;
}

export function transferRules(draft: TransferDraft, target: ReturnType<typeof nonzeroAddress>, decimals: number) {
  const recipient = nonzeroAddress(draft.recipient);
  const maxTransactionValue = rawAmount(draft.perTransaction, decimals);
  const maxCumulativeValue = rawAmount(draft.cumulative, decimals);
  if (maxTransactionValue > maxCumulativeValue) throw new Error('The cumulative cap must cover one transfer.');
  const hours = Number(draft.hours);
  const hasWholeHours = /^\d+$/.test(draft.hours) && Number.isInteger(hours);
  const outsideValidityWindow = hours < 1 || hours > 168;
  if (!hasWholeHours || outsideValidityWindow) {
    throw new Error('Enter a validity period of 1 to 168 hours.');
  }
  return {
    ttlSeconds: hours * 3600,
    recipient,
    actions: [
      {
        action: actionLabel(toFunctionSelector(transferSignature)),
        constraints: [{ index: 0, check: Check.EQUALS, value: addressWord(recipient) }],
      },
    ],
    limits: [
      {
        asset: target,
        direction: Direction.OUTFLOW,
        capacity: UNLIMITED_CAPACITY,
        maxTransactionValue,
        maxCumulativeValue,
        refillPeriod: 0,
        refillAmount: BigInt(0),
        available: BigInt(0),
        cumulativeUsed: BigInt(0),
      },
    ],
  };
}
