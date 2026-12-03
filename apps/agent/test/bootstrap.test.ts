import { describe, expect, it, vi } from 'vitest';
import { decodeFunctionData, getAddress, toFunctionSelector, zeroAddress, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { agentMandateAbi, getKaiChain, type Deployment } from '@kai/shared';
import { bootstrapPrincipal } from '../src/chain/bootstrap.ts';
import type { ChainContext } from '../src/chain/clients.ts';

const DEPLOYER = privateKeyToAccount('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80');
const OWNER = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
const AGENT = getAddress('0x70997970C51812dc3A010C7d01b50e0d17dc79C8');
const TREASURY = getAddress('0x000000000000000000000000000000000000dEaD');
const VAULT = getAddress('0x1111111111111111111111111111111111111111');
const SAUCE = getAddress('0x0000000000000000000000000000000000120f46');
const WHBAR = getAddress('0x0000000000000000000000000000000000003ad2');

const DEPLOYMENT: Deployment = {
  chainId: 296,
  deployer: DEPLOYER.address,
  enforcer: getAddress('0x2222222222222222222222222222222222222222'),
  complianceProvider: getAddress('0x3333333333333333333333333333333333333333'),
  agentMandate: getAddress('0x4444444444444444444444444444444444444444'),
  agentExecutor: getAddress('0x5555555555555555555555555555555555555555'),
  kaiVault: VAULT,
  deployedAtBlock: 1,
  tokens: {
    kUSDC: getAddress('0x6666666666666666666666666666666666666666'),
    kTBILL: getAddress('0x7777777777777777777777777777777777777777'),
  },
};

function makeChain(chainId: number, overrides?: { vaultCode?: Hex | undefined }) {
  const readContract = vi.fn(async ({ functionName }: { functionName: string }) => {
    if (functionName === 'checkPrincipal') return [false] as const;
    if (functionName === 'balanceOf') return 0n;
    if (functionName === 'getMandate') return { agent: zeroAddress, revoked: false, validUntil: 0 };
    throw new Error(`Unexpected readContract: ${functionName}`);
  });
  const getCode = vi.fn(async () => (overrides && 'vaultCode' in overrides ? overrides.vaultCode : ('0x6000' as Hex)));
  const waitForTransactionReceipt = vi.fn(async () => ({ status: 'success' as const }));
  const chain = {
    chainId,
    chain: getKaiChain(chainId),
    publicClient: { readContract, getCode, waitForTransactionReceipt },
  } as unknown as ChainContext;
  return { chain, readContract, getCode, waitForTransactionReceipt };
}

describe('bootstrapPrincipal', () => {
  it('rejects EIP-7702 bootstrap on Hedera Testnet when no KaiVault address is supplied', async () => {
    const { chain } = makeChain(296);
    await expect(
      bootstrapPrincipal({
        chain,
        rpcUrl: 'https://testnet.hashio.io/api',
        deployment: DEPLOYMENT,
        deployer: DEPLOYER,
        principal: OWNER,
        agent: AGENT,
        treasury: TREASURY,
      }),
    ).rejects.toThrow(/does not support EIP-7702/i);
  });

  it('rejects a KaiVault address with no deployed bytecode', async () => {
    const { chain } = makeChain(296, { vaultCode: '0x' });
    await expect(
      bootstrapPrincipal({
        chain,
        rpcUrl: 'https://testnet.hashio.io/api',
        deployment: DEPLOYMENT,
        deployer: DEPLOYER,
        principal: OWNER,
        vaultAddress: VAULT,
        agent: AGENT,
        treasury: TREASURY,
      }),
    ).rejects.toThrow(/No contract code found at KaiVault/);
  });

  it('bootstraps a KaiVault principal without EIP-7702, associating HTS tokens and self-granting via ownerCall', async () => {
    const { chain } = makeChain(296);
    const deployerWrites: Array<{ address: Address; functionName: string; args: readonly unknown[] }> = [];
    const ownerWrites: Array<{ address: Address; functionName: string; args: readonly unknown[] }> = [];
    const signAuthorization = vi.fn();
    const sendTransaction = vi.fn();
    let txIndex = 0;
    const nextHash = () => `0x${String(++txIndex).padStart(64, '0')}` as Hex;

    const createWallet = (account: typeof DEPLOYER) =>
      ({
        writeContract: vi.fn(async (call: { address: Address; functionName: string; args: readonly unknown[] }) => {
          (account.address === DEPLOYER.address ? deployerWrites : ownerWrites).push(call);
          return nextHash();
        }),
        signAuthorization,
        sendTransaction,
      }) as unknown as ReturnType<NonNullable<Parameters<typeof bootstrapPrincipal>[0]['createWallet']>>;

    const resolved = await bootstrapPrincipal({
      chain,
      rpcUrl: 'https://testnet.hashio.io/api',
      deployment: DEPLOYMENT,
      deployer: DEPLOYER,
      principal: OWNER,
      vaultAddress: VAULT,
      associateTokens: [SAUCE, WHBAR],
      feeLimits: { capPerCall: 200_000_000n, budget: 600_000_000n },
      agent: AGENT,
      treasury: TREASURY,
      createWallet,
    });

    expect(resolved).toBe(VAULT);
    expect(signAuthorization).not.toHaveBeenCalled();
    expect(sendTransaction).not.toHaveBeenCalled();

    // Compliance and token minting target the vault principal, not the owner EOA.
    expect(deployerWrites.map((call) => call.functionName)).toEqual(['grantPrincipal', 'mint', 'mint']);
    expect(deployerWrites[0]?.args[0]).toBe(VAULT);
    expect(deployerWrites[1]?.args[0]).toBe(VAULT);
    expect(deployerWrites[2]?.args[0]).toBe(VAULT);

    // Owner calls associate() for both HTS tokens, sets fee limits, then self-grants the mandate via ownerCall.
    expect(ownerWrites.map((call) => [call.address, call.functionName])).toEqual([
      [VAULT, 'ownerCall'],
      [VAULT, 'ownerCall'],
      [VAULT, 'setFeeLimits'],
      [VAULT, 'ownerCall'],
    ]);
    const associateSelector = toFunctionSelector('associate()');
    expect(ownerWrites[0]?.args).toEqual([SAUCE, 0n, associateSelector]);
    expect(ownerWrites[1]?.args).toEqual([WHBAR, 0n, associateSelector]);
    expect(ownerWrites[2]?.args).toEqual([200_000_000n, 600_000_000n]);

    const grantOwnerCall = ownerWrites[3]!;
    expect(grantOwnerCall.args[0]).toBe(DEPLOYMENT.agentMandate);
    expect(grantOwnerCall.args[1]).toBe(0n);
    const decoded = decodeFunctionData({ abi: agentMandateAbi, data: grantOwnerCall.args[2] as Hex });
    expect(decoded.functionName).toBe('grantMandate');
    expect((decoded.args[0] as { principal: Address; agent: Address }).principal).toBe(VAULT);
    expect((decoded.args[0] as { principal: Address; agent: Address }).agent).toBe(AGENT);
    expect(decoded.args[1]).toBe('0x');
  });
});
