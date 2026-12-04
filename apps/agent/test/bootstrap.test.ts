import { describe, expect, it, vi } from 'vitest';
import { getAddress, parseUnits, zeroAddress, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { getKaiChain, type Deployment } from '@kai/shared';
import { bootstrapPrincipal } from '../src/chain/bootstrap.ts';
import type { ChainContext } from '../src/chain/clients.ts';

const DEPLOYER = privateKeyToAccount('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80');
const PRINCIPAL = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
const AGENT = getAddress('0x70997970C51812dc3A010C7d01b50e0d17dc79C8');
const TREASURY = getAddress('0x000000000000000000000000000000000000dEaD');
const EXECUTOR = getAddress('0x1111111111111111111111111111111111111111');
const TOKEN = getAddress('0x0000000000000000000000000000000000120f46');

const DEPLOYMENT: Deployment = {
  chainId: 296,
  deployer: DEPLOYER.address,
  complianceProvider: getAddress('0x3333333333333333333333333333333333333333'),
  agentMandate: getAddress('0x4444444444444444444444444444444444444444'),
  agentExecutor: getAddress('0x5555555555555555555555555555555555555555'),
  standaloneExecutorFactory: getAddress('0x6666666666666666666666666666666666666666'),
  deployedAtBlock: 1,
  tokens: {},
};

describe('bootstrapPrincipal', () => {
  it('creates and funds a StandaloneExecutor without EIP-7702, and the principal grants the mandate as itself', async () => {
    const readContract = vi.fn(async ({ functionName }: { functionName: string }) => {
      if (functionName === 'decimals') return 6;
      if (functionName === 'checkPrincipal') return [false] as const;
      if (functionName === 'executorOf') return EXECUTOR;
      if (functionName === 'balanceOf') return 0n;
      if (functionName === 'getMandate') return { principal: zeroAddress, revoked: false, validUntil: 0 };
      throw new Error(`Unexpected readContract: ${functionName}`);
    });
    const chain = {
      chainId: 296,
      chain: getKaiChain(296),
      publicClient: {
        readContract,
        getBlock: async () => ({ timestamp: 123000n, number: 42n }),
        getCode: vi.fn(async () => '0x' as Hex),
        waitForTransactionReceipt: vi.fn(async () => ({ status: 'success' as const })),
      },
    } as unknown as ChainContext;
    const writes: Array<{ from: Address; address: Address; functionName: string; args: readonly unknown[] }> = [];
    const signAuthorization = vi.fn();
    const createWallet = (account: typeof DEPLOYER) =>
      ({
        writeContract: vi.fn(async (call: { address: Address; functionName: string; args: readonly unknown[] }) => {
          writes.push({ from: account.address, ...call });
          return `0x${String(writes.length).padStart(64, '0')}` as Hex;
        }),
        signAuthorization,
      }) as unknown as ReturnType<NonNullable<Parameters<typeof bootstrapPrincipal>[0]['createWallet']>>;

    const executor = await bootstrapPrincipal({
      chain,
      rpcUrl: 'https://testnet.hashio.io/api',
      deployment: DEPLOYMENT,
      deployer: DEPLOYER,
      principal: PRINCIPAL,
      agent: AGENT,
      token: TOKEN,
      fundAmount: '1000',
      treasury: TREASURY,
      createWallet,
    });

    expect(executor).toBe(EXECUTOR);
    expect(signAuthorization).not.toHaveBeenCalled();
    expect(writes.map((call) => [call.from, call.address, call.functionName])).toEqual([
      [DEPLOYER.address, DEPLOYMENT.complianceProvider, 'grantPrincipal'],
      [PRINCIPAL.address, DEPLOYMENT.standaloneExecutorFactory, 'create'],
      [PRINCIPAL.address, TOKEN, 'transfer'],
      [PRINCIPAL.address, DEPLOYMENT.agentMandate, 'grantMandate'],
    ]);
    expect(writes[0]?.args[0]).toBe(PRINCIPAL.address);
    expect(writes[1]?.args).toEqual([PRINCIPAL.address]);
    expect(writes[2]?.args).toEqual([EXECUTOR, parseUnits('1000', 6)]);
    const grant = writes[3]?.args[0] as { principal: Address; agent: Address; target: Address };
    expect(grant).toMatchObject({
      principal: PRINCIPAL.address,
      agent: AGENT,
      target: TOKEN,
      validUntil: 123000 + 7 * 86400,
    });
    expect(readContract).toHaveBeenCalledWith(
      expect.objectContaining({ functionName: 'getMandate', blockNumber: 42n }),
    );
    expect(writes[3]?.args[1]).toBe('0x');
  });
});
