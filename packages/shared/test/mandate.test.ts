import { describe, expect, it } from 'vitest';
import { toFunctionSelector } from 'viem';
import {
  actionLabel,
  addressWord,
  deploymentSchema,
  kaiEventSchema,
  kaiVaultAbi,
  mandateReasonFromIndex,
  selectorOf,
  supportsEip7702,
  txExplorerUrl,
  uintWord,
} from '../src/index';

describe('mandate helpers', () => {
  it('left-aligns the selector like bytes32(bytes4(data))', () => {
    const transfer = toFunctionSelector('transfer(address,uint256)');
    expect(transfer).toBe('0xa9059cbb');
    expect(actionLabel(transfer)).toBe(`0xa9059cbb${'0'.repeat(56)}`);
    expect(selectorOf(actionLabel(transfer))).toBe(transfer);
  });

  it('encodes addresses and integers as calldata words', () => {
    expect(addressWord('0x00000000000000000000000000000000000000AB')).toBe(`0x${'0'.repeat(62)}ab`);
    expect(uintWord(1000n)).toBe(`0x${'0'.repeat(61)}3e8`);
  });

  it('maps on-chain reason indexes to names in declaration order', () => {
    expect(mandateReasonFromIndex(0)).toBe('OK');
    expect(mandateReasonFromIndex(8)).toBe('CONSTRAINT_FAILED');
    expect(mandateReasonFromIndex(10)).toBe('OVER_TX_CAP');
    expect(mandateReasonFromIndex(99)).toBe('OTHER');
  });

  it('builds explorer links for Sepolia and Hedera, none for anvil', () => {
    const hash = `0x${'1'.repeat(64)}`;
    expect(txExplorerUrl(11155111, hash)).toBe(`https://sepolia.etherscan.io/tx/${hash}`);
    expect(txExplorerUrl(296, hash)).toBe(`https://hashscan.io/testnet/tx/${hash}`);
    expect(txExplorerUrl(31337, hash)).toBeUndefined();
  });

  it('marks Hedera Testnet as non-EIP-7702 and Ethereum chains as EIP-7702 capable', () => {
    expect(supportsEip7702(296)).toBe(false);
    expect(supportsEip7702(11155111)).toBe(true);
    expect(supportsEip7702(31337)).toBe(true);
  });

  it('accepts deployments with or without a KaiVault address and exposes vault ABI entries', () => {
    const base = {
      chainId: 296,
      deployer: '0x0000000000000000000000000000000000000001',
      enforcer: '0x0000000000000000000000000000000000000002',
      complianceProvider: '0x0000000000000000000000000000000000000003',
      agentMandate: '0x0000000000000000000000000000000000000004',
      agentExecutor: '0x0000000000000000000000000000000000000005',
      deployedAtBlock: 100,
      tokens: {},
    };
    expect(deploymentSchema.parse(base).kaiVault).toBeUndefined();
    expect(deploymentSchema.parse({ ...base, kaiVault: '0x0000000000000000000000000000000000000006' }).kaiVault).toBe(
      '0x0000000000000000000000000000000000000006',
    );
    const names = kaiVaultAbi.filter((item) => 'name' in item).map((item) => item.name);
    expect(names).toEqual(expect.arrayContaining(['execute', 'executePayable', 'ownerCall', 'setFeeLimits']));
    expect(names).toEqual(expect.arrayContaining(['FeeOverCap', 'FeeOverBudget', 'NotOwner', 'OwnerCallFailed']));
  });
});

describe('event schema', () => {
  it('accepts a blocked transaction event and rejects an unknown kind', () => {
    const blocked = {
      id: '1',
      ts: new Date(0).toISOString(),
      kind: 'tx_blocked',
      stage: 'preflight',
      target: '0x0000000000000000000000000000000000000001',
      action: actionLabel('0xa9059cbb'),
      reason: 'OVER_TX_CAP',
    };
    expect(kaiEventSchema.parse(blocked).kind).toBe('tx_blocked');
    expect(kaiEventSchema.safeParse({ ...blocked, kind: 'nope' }).success).toBe(false);
  });
});
