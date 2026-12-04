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
  standaloneExecutorFactoryAbi,
  supportsEip7702,
  UNLIMITED_CAPACITY,
  type Deployment,
} from '@kai/shared';
import type { ChainContext } from './clients.ts';

export type BootstrapWalletClient = WalletClient<Transport, Chain, PrivateKeyAccount>;

export interface BootstrapOptions {
  chain: ChainContext;
  rpcUrl: string;
  deployment: Deployment;
  /** Operator of the compliance provider (the deployer). */
  deployer: PrivateKeyAccount;
  /** The principal's EOA. It is the RAMS principal on every chain and grants the mandate directly. */
  principal: PrivateKeyAccount;
  agent: Address;
  /** Token of the demo mandate: an existing ERC-20 or HTS token that the principal holds. */
  token: Address;
  /** On chains without EIP-7702, the amount the principal moves into its StandaloneExecutor, in token units. */
  fundAmount?: string | undefined;
  /** The only recipient the demo mandate allows. */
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
 * Prepares a principal for the demo, idempotently: compliance record, the executor the agent acts through, and a
 * transfer mandate for the agent. On Ethereum/Anvil the principal's EOA delegates to the AgentExecutor (EIP-7702) and
 * keeps its funds. On chains without EIP-7702, such as Hedera Testnet, the factory deploys the principal's
 * StandaloneExecutor and the principal funds it. In both cases the principal grants the mandate directly.
 * In the product the wizard does these steps from the principal's wallet; this is the scripted equivalent.
 * Returns the executor address.
 */
export async function bootstrapPrincipal(options: BootstrapOptions): Promise<Address> {
  const { chain, deployment, deployer, principal, agent, token, treasury } = options;
  const log = options.log ?? (() => {});
  const { publicClient } = chain;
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

  const identityRef = keccak256(toHex(`kai-demo:${principal.address.toLowerCase()}`));
  const decimals = await publicClient.readContract({ address: token, abi: erc20Abi, functionName: 'decimals' });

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
        chain: chain.chain,
        account: deployer,
        address: deployment.complianceProvider,
        abi: complianceProviderAbi,
        functionName: 'grantPrincipal',
        args: [principal.address, identityRef, 0],
      }),
    );
  }

  let executor: Address = principal.address;
  if (supportsEip7702(chain.chainId)) {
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
  } else {
    executor = await publicClient.readContract({
      address: deployment.standaloneExecutorFactory,
      abi: standaloneExecutorFactoryAbi,
      functionName: 'executorOf',
      args: [principal.address],
    });
    const code = await publicClient.getCode({ address: executor });
    if (!code || code === '0x') {
      log("Creating the principal's StandaloneExecutor");
      await confirm(
        await asPrincipal.writeContract({
          chain: chain.chain,
          account: principal,
          address: deployment.standaloneExecutorFactory,
          abi: standaloneExecutorFactoryAbi,
          functionName: 'create',
          args: [principal.address],
        }),
      );
    }
    if (options.fundAmount) {
      const amount = parseUnits(options.fundAmount, decimals);
      const balance = await publicClient.readContract({
        address: token,
        abi: erc20Abi,
        functionName: 'balanceOf',
        args: [executor],
      });
      if (balance < amount) {
        log('Funding the StandaloneExecutor');
        await confirm(
          await asPrincipal.writeContract({
            chain: chain.chain,
            account: principal,
            address: token,
            abi: erc20Abi,
            functionName: 'transfer',
            args: [executor, amount - balance],
          }),
        );
      }
    }
  }

  const block = await publicClient.getBlock();
  const existing = await publicClient.readContract({
    address: deployment.agentMandate,
    abi: agentMandateAbi,
    functionName: 'getMandate',
    args: [agent, principal.address, token],
    blockNumber: block.number,
  });
  const now = Number(block.timestamp);
  if (existing.principal !== zeroAddress && !existing.revoked && now <= existing.validUntil) {
    log('A mandate for this agent and token is already active; leaving it as is');
    return executor;
  }

  // The demo starts with a full bucket of 500 tokens and replenishes it by 100 tokens per hour.
  const bucket = options.rateLimitDemo
    ? {
        capacity: parseUnits('500', decimals),
        available: parseUnits('500', decimals),
        refillAmount: parseUnits('100', decimals),
        refillPeriod: 3600,
      }
    : { capacity: UNLIMITED_CAPACITY, available: 0n, refillAmount: 0n, refillPeriod: 0 };

  log('Granting the transfer mandate to the agent');
  await confirm(
    await asPrincipal.writeContract({
      chain: chain.chain,
      account: principal,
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
          target: token,
          actions: [
            {
              action: actionLabel(toFunctionSelector('transfer(address,uint256)')),
              constraints: [{ index: 0, check: Check.EQUALS, value: addressWord(treasury) }],
            },
          ],
          limits: [
            {
              asset: token,
              direction: Direction.OUTFLOW,
              ...bucket,
              maxTransactionValue: parseUnits(options.perTransactionCap ?? '1000', decimals),
              maxCumulativeValue: parseUnits(options.cumulativeCap ?? '5000', decimals),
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
  return executor;
}
