import {
  concat,
  createWalletClient,
  erc20Abi,
  http,
  keccak256,
  parseUnits,
  toFunctionSelector,
  toHex,
  zeroAddress,
  zeroHash,
  type Address,
  type Hex,
  type PrivateKeyAccount,
} from 'viem';
import {
  actionLabel,
  addressWord,
  agentMandateAbi,
  Check,
  complianceProviderAbi,
  Direction,
  kaiTokenAbi,
  UNLIMITED_CAPACITY,
  type Deployment,
} from '@kai/shared';
import type { ChainContext } from './clients.ts';

export interface BootstrapOptions {
  chain: ChainContext;
  rpcUrl: string;
  deployment: Deployment;
  /** Owner of the compliance provider and the demo tokens (the deployer). */
  deployer: PrivateKeyAccount;
  /** The principal's EOA. It is delegated to the RAMS AgentExecutor with EIP-7702. */
  principal: PrivateKeyAccount;
  agent: Address;
  /** The only recipient the demo mandate allows for kUSDC transfers. */
  treasury: Address;
  perTransactionCap?: string;
  cumulativeCap?: string;
  validityDays?: number;
  rateLimitDemo?: boolean;
  log?: (message: string) => void;
}

/**
 * Prepares a principal for the demo, idempotently: compliance record, demo token balances, EIP-7702 delegation to
 * the AgentExecutor, and a kUSDC mandate for the agent (transfer to the treasury only, with per-tx and cumulative caps).
 * In the product the wizard does these steps from the principal's wallet; this is the scripted equivalent.
 */
export async function bootstrapPrincipal(options: BootstrapOptions): Promise<void> {
  const { chain, deployment, deployer, principal, agent, treasury } = options;
  const log = options.log ?? (() => {});
  const { publicClient } = chain;
  const transport = http(options.rpcUrl);
  const asDeployer = createWalletClient({ chain: chain.chain, transport, account: deployer });
  const asPrincipal = createWalletClient({ chain: chain.chain, transport, account: principal });
  const confirm = async (hash: Hex) => {
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') {
      throw new Error(`Transaction ${hash} reverted`);
    }
  };

  const usdc = deployment.tokens.kUSDC;
  const tbill = deployment.tokens.kTBILL;
  if (!usdc || !tbill) {
    throw new Error('The deployment has no kUSDC or kTBILL token.');
  }
  const identityRef = keccak256(toHex(`kai-demo:${principal.address.toLowerCase()}`));

  const [eligible] = await publicClient.readContract({
    address: deployment.complianceProvider,
    abi: complianceProviderAbi,
    functionName: 'checkPrincipal',
    args: [principal.address, identityRef],
  });
  if (!eligible) {
    log('Granting the principal a compliance record');
    await confirm(
      await asDeployer.writeContract({
        address: deployment.complianceProvider,
        abi: complianceProviderAbi,
        functionName: 'grantPrincipal',
        args: [principal.address, identityRef, 0],
      }),
    );
  }

  for (const [token, amount] of [
    [usdc, parseUnits('10000', 6)],
    [tbill, parseUnits('100', 18)],
  ] as const) {
    const balance = await publicClient.readContract({
      address: token,
      abi: erc20Abi,
      functionName: 'balanceOf',
      args: [principal.address],
    });
    if (balance < amount) {
      log(`Minting demo tokens ${token}`);
      await confirm(
        await asDeployer.writeContract({
          address: token,
          abi: kaiTokenAbi,
          functionName: 'mint',
          args: [principal.address, amount - balance],
        }),
      );
    }
  }

  const delegationCode = concat(['0xef0100', deployment.agentExecutor]).toLowerCase();
  const code = await publicClient.getCode({ address: principal.address });
  if (code?.toLowerCase() !== delegationCode) {
    log('Delegating the principal account to the AgentExecutor (EIP-7702)');
    const authorization = await asPrincipal.signAuthorization({
      contractAddress: deployment.agentExecutor,
      executor: 'self',
    });
    await confirm(
      await asPrincipal.sendTransaction({ authorizationList: [authorization], to: principal.address, data: '0x' }),
    );
  }

  const existing = await publicClient.readContract({
    address: deployment.agentMandate,
    abi: agentMandateAbi,
    functionName: 'getMandate',
    args: [agent, principal.address, usdc],
  });
  const now = Math.floor(Date.now() / 1000);
  if (existing.agent !== zeroAddress && !existing.revoked && existing.validUntil > now) {
    log('A kUSDC mandate for this agent is already active; leaving it as is');
    return;
  }

  // The demo starts with a full 500 kUSDC bucket and replenishes it by 100 kUSDC per hour.
  const bucket = options.rateLimitDemo
    ? {
        capacity: parseUnits('500', 6),
        available: parseUnits('500', 6),
        refillAmount: parseUnits('100', 6),
        refillPeriod: 3600,
      }
    : { capacity: UNLIMITED_CAPACITY, available: 0n, refillAmount: 0n, refillPeriod: 0 };

  log('Granting the kUSDC mandate to the agent');
  await confirm(
    await asPrincipal.writeContract({
      address: deployment.agentMandate,
      abi: agentMandateAbi,
      functionName: 'grantMandate',
      args: [
        {
          agent,
          validFrom: 0,
          validUntil: now + (options.validityDays ?? 7) * 24 * 60 * 60,
          principal: principal.address,
          complianceProvider: deployment.complianceProvider,
          identityRef,
          target: usdc,
          actions: [
            {
              action: actionLabel(toFunctionSelector('transfer(address,uint256)')),
              constraints: [{ index: 0, check: Check.EQUALS, value: addressWord(treasury) }],
            },
          ],
          limits: [
            {
              asset: usdc,
              direction: Direction.OUTFLOW,
              ...bucket,
              maxTransactionValue: parseUnits(options.perTransactionCap ?? '1000', 6),
              maxCumulativeValue: parseUnits(options.cumulativeCap ?? '5000', 6),
              cumulativeUsed: 0n,
            },
          ],
          metadata: zeroHash,
          deadline: 0n,
        },
        '0x',
      ],
    }),
  );
}
