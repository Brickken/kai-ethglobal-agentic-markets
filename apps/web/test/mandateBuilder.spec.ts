import { describe, expect, it } from 'vitest';
import { inspectAbi, transferRules, transferSignature } from '@/mandates/mandateDraft';

const target = '0x0000000000000000000000000000000000000011';
const recipient = '0x0000000000000000000000000000000000000022';
const draft = { recipient, perTransaction: '1.000001', cumulative: '3', hours: '24' };

describe('mandate builder', () => {
  it('inspects transfer inputs and preserves overloaded signatures', () => {
    expect(
      inspectAbi('')
        .find((fn) => fn.signature === transferSignature)
        ?.inputs.map((input) => input.type),
    ).toEqual(['address', 'uint256']);
    const abi = ['address', 'uint256'].map((type) => ({
      type: 'function',
      name: 'update',
      stateMutability: 'nonpayable',
      inputs: [{ name: 'value', type }],
    }));
    expect(inspectAbi(JSON.stringify(abi)).map(({ signature }) => signature)).toEqual([
      'update(address)',
      'update(uint256)',
    ]);
  });

  it('encodes the exact transfer selector, recipient and token precision', () => {
    const rules = transferRules(draft, target, 6);
    expect(rules.actions[0]).toEqual({
      action: `0xa9059cbb${'0'.repeat(56)}`,
      constraints: [{ index: 0, check: 0, value: `0x${'0'.repeat(62)}22` }],
    });
    expect(rules.limits[0]).toMatchObject({
      asset: target,
      direction: 0,
      maxTransactionValue: 1_000_001n,
      maxCumulativeValue: 3_000_000n,
    });
    expect(rules.ttlSeconds).toBe(86_400);
  });

  it('rejects rounded amounts, inverted caps and unbounded durations', () => {
    expect(() => transferRules(draft, target, 5)).toThrow('decimal places');
    expect(() => transferRules({ ...draft, cumulative: '1' }, target, 6)).toThrow('cumulative cap');
    expect(() => transferRules({ ...draft, hours: '169' }, target, 6)).toThrow('validity period');
  });
});
