import {
  concat,
  createWalletClient,
  encodeFunctionData,
  erc20Abi,
  http,
  keccak256,
  parseAbi,
  parseUnits,
  toFunctionSelector,
  toHex,
  zeroAddress,
  zeroHash,
  type Address,
  type Chain,
  type Hex,
  type PrivateKeyAccount,
  type Transport,
  type WalletClient,
} from 'viem';
import {
  actionLabel,
  addressWord,
  agentMandateAbi,
  Check,
  complianceProviderAbi,
  Direction,
  kaiTokenAbi,
  kaiVaultAbi,
  supportsEip7702,
  UNLIMITED_CAPACITY,
  type Deployment,
} from '@kai/shared';
import type { ChainContext } from './clients.ts';

const hrc719Abi = parseAbi(['function associate() returns (uint256)']);

export interface BootstrapFeeLimits {
  capPerCall: bigint;
  budget: bigint;
}

export type BootstrapWalletClient = WalletClient<Transport, Chain, PrivateKeyAccount>;

export interface BootstrapOptions {
  chain: ChainContext;
  rpcUrl: string;
  deployment: Deployment;
  /** Owner of the compliance provider and the demo tokens (the deployer). */
  deployer: PrivateKeyAccount;
  /** Principal EOA (for EIP-7702) or KaiVault owner EOA (when vaultAddress is provided). */
  principal: PrivateKeyAccount;
  /** Optional KaiVault contract acting as the RAMS principal on chains without EIP-7702 (e.g. Hedera Testnet). */
  vaultAddress?: Address | undefined;
  /** Optional HTS tokens to associate with the KaiVault via HIP-719 token.associate(). */
  associateTokens?: readonly Address[] | undefined;
  /** Optional native-coin fee cap and budget configured on the KaiVault via setFeeLimits. */
  feeLimits?: BootstrapFeeLimits | undefined;
  agent: Address;
  /** The only recipient the demo mandate allows for kUSDC transfers. */
  treasury: Address;
  perTransactionCap?: string;
  cumulativeCap?: string;
  validityDays?: number;
  rateLimitDemo?: boolean;
  log?: (message: string) => void;
  /** Optional wallet client factory for unit tests. */
  createWallet?: (account: PrivateKeyAccount) => BootstrapWalletClient;
}

/**
 * Prepares a principal for the demo, idempotently: compliance record, demo token balances, account setup
 * (EIP-7702 delegation on Ethereum/Anvil, or KaiVault contract principal with optional HTS association and fee limits
 * on chains without EIP-7702 such as Hedera Testnet), and a kUSDC mandate for the agent.
 * In the product the wizard does these steps from the principal's wallet; this is the scripted equivalent.
 */
export async function bootstrapPrincipal(options: BootstrapOptions): Promise<Address> {
  const { chain, deployment, deployer, principal, vaultAddress, agent, treasury } = options;
  const log = options.log ?? (() => {});
  const { publicClient } = chain;
  if (!vaultAddress && !supportsEip7702(chain.chainId)) {
    throw new Error(
      `Chain ${chain.chainId} does not support EIP-7702 delegation. Deploy a KaiVault and pass vaultAddress (KAI_VAULT_ADDRESS or deployment.kaiVault).`,
    );
  }
  const principalAddress = vaultAddress ?? principal.address;
  const makeWallet =
    options.createWallet ??
    ((account: PrivateKeyAccount): BootstrapWalletClient =>
      createWalletClient({ chain: chain.chain, transport: http(options.rpcUrl), account }));
  const asDeployer = makeWallet(deployer);
  const asPrincipal = makeWallet(principal);
  const confirm = async (hash: Hex) => {
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') {
      throw new Error(`Transaction ${hash} reverted`);
    }
  };
  const ownerCall = async (target: Address, data: Hex, value = 0n) => {
    if (!vaultAddress) {
      throw new Error('ownerCall requires vaultAddress');
    }
    await confirm(
      await asPrincipal.writeContract({
        chain: chain.chain,
        account: principal,
        address: vaultAddress,
        abi: kaiVaultAbi,
        functionName: 'ownerCall',
        args: [target, value, data],
      }),
    );
  };

  const usdc = deployment.tokens.kUSDC;
  const tbill = deployment.tokens.kTBILL;
  if (!usdc || !tbill) {
    throw new Error('The deployment has no kUSDC or kTBILL token.');
  }
  const identityRef = keccak256(toHex(`kai-demo:${principalAddress.toLowerCase()}`));

  if (vaultAddress) {
    const code = await publicClient.getCode({ address: vaultAddress });
    if (!code || code === '0x') {
      throw new Error(`No contract code found at KaiVault address ${vaultAddress}`);
    }
  }

  const [eligible] = await publicClient.readContract({
    address: deployment.complianceProvider,
    abi: complianceProviderAbi,
    functionName: 'checkPrincipal',
    args: [principalAddress, identityRef],
  });
  if (!eligible) {
    log('Granting the principal a compliance record');
    await confirm(
      await asDeployer.writeContract({
        chain: chain.chain,
        account: deployer,
        address: deployment.complianceProvider,
        abi: complianceProviderAbi,
        functionName: 'grantPrincipal',
        args: [principalAddress, identityRef, 0],
      }),
    );
  }

  if (vaultAddress && options.associateTokens?.length) {
    const associateData = encodeFunctionData({ abi: hrc719Abi, functionName: 'associate' });
    for (const token of options.associateTokens) {
      log(`Associating HTS token ${token} with KaiVault`);
      await ownerCall(token, associateData);
    }
  }

  for (const [token, amount] of [
    [usdc, parseUnits('10000', 6)],
    [tbill, parseUnits('100', 18)],
  ] as const) {
    const balance = await publicClient.readContract({
      address: token,
      abi: erc20Abi,
      functionName: 'balanceOf',
      args: [principalAddress],
    });
    if (balance < amount) {
      log(`Minting demo tokens ${token}`);
      await confirm(
        await asDeployer.writeContract({
          chain: chain.chain,
          account: deployer,
          address: token,
          abi: kaiTokenAbi,
          functionName: 'mint',
          args: [principalAddress, amount - balance],
        }),
      );
    }
  }

  if (vaultAddress) {
    if (options.feeLimits) {
      log('Setting KaiVault native fee limits');
      await confirm(
        await asPrincipal.writeContract({
          chain: chain.chain,
          account: principal,
          address: vaultAddress,
          abi: kaiVaultAbi,
          functionName: 'setFeeLimits',
          args: [options.feeLimits.capPerCall, options.feeLimits.budget],
        }),
      );
    }
  } else {
    const delegationCode = concat(['0xef0100', deployment.agentExecutor]).toLowerCase();
    const code = await publicClient.getCode({ address: principal.address });
    if (code?.toLowerCase() !== delegationCode) {
      log('Delegating the principal account to the AgentExecutor (EIP-7702)');
      const authorization = await asPrincipal.signAuthorization({
        account: principal,
        contractAddress: deployment.agentExecutor,
        executor: 'self',
      });
      await confirm(
        await asPrincipal.sendTransaction({
          chain: chain.chain,
          account: principal,
          authorizationList: [authorization],
          to: principal.address,
          data: '0x',
        }),
      );
    }
  }

  const existing = await publicClient.readContract({
    address: deployment.agentMandate,
    abi: agentMandateAbi,
    functionName: 'getMandate',
    args: [agent, principalAddress, usdc],
  });
  const now = Math.floor(Date.now() / 1000);
  if (existing.agent !== zeroAddress && !existing.revoked && existing.validUntil > now) {
    log('A kUSDC mandate for this agent is already active; leaving it as is');
    return principalAddress;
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

  const grantParams = {
    agent,
    validFrom: 0,
    validUntil: now + (options.validityDays ?? 7) * 24 * 60 * 60,
    principal: principalAddress,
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
  };

  log(vaultAddress ? 'Granting the kUSDC mandate from the KaiVault' : 'Granting the kUSDC mandate to the agent');
  if (vaultAddress) {
    const grantData = encodeFunctionData({
      abi: agentMandateAbi,
      functionName: 'grantMandate',
      args: [grantParams, '0x'],
    });
    await ownerCall(deployment.agentMandate, grantData);
  } else {
    await confirm(
      await asPrincipal.writeContract({
        chain: chain.chain,
        account: principal,
        address: deployment.agentMandate,
        abi: agentMandateAbi,
        functionName: 'grantMandate',
        args: [grantParams, '0x'],
      }),
    );
  }
  return principalAddress;
}
