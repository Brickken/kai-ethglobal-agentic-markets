import {
  concat,
  maxUint256,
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
import { exactInputSingleWords } from '../actions/uniswapV3.ts';
import type { ChainContext } from './clients.ts';

/** Compliance identity reference the demo bootstrap records for a principal. */
export const demoIdentityRef = (principal: Address): Hex => keccak256(toHex(`kai-demo:${principal.toLowerCase()}`));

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

  const identityRef = demoIdentityRef(principal.address);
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

export interface SwapMandateOptions {
  chain: ChainContext;
  rpcUrl: string;
  deployment: Deployment;
  /** The principal's EOA, already registered with the compliance provider and delegated (see bootstrapPrincipal). */
  principal: PrivateKeyAccount;
  agent: Address;
  /** The account that holds the funds and receives the output: the principal's EOA on EIP-7702 chains. */
  executor: Address;
  router: Address;
  tokenIn: Address;
  tokenOut: Address;
  /** Caps on the sell token, in token units. Defaults: 5,000 per swap, 20,000 in total. */
  perSwapCap?: string;
  cumulativeCap?: string;
  validityDays?: number;
  log?: (message: string) => void;
  createWallet?: (account: PrivateKeyAccount) => BootstrapWalletClient;
}

/**
 * Grants the agent a second mandate, on the Uniswap v3 SwapRouter02, idempotently: exactInputSingle only, with the
 * sell token, buy token and recipient fixed, caps on the sell token's outflow and an uncapped inflow of the buy token
 * (so the agent's preflight can declare it). The principal also approves the router for the sell token, as the
 * operator would in the wizard; the agent itself gets no approve permission. Assumes an EIP-7702 executor.
 */
export async function grantSwapMandate(options: SwapMandateOptions): Promise<void> {
  const { chain, deployment, principal, agent, executor, router, tokenIn, tokenOut } = options;
  const log = options.log ?? (() => {});
  const { publicClient } = chain;
  const wallet =
    options.createWallet?.(principal) ??
    createWalletClient({ chain: chain.chain, transport: http(options.rpcUrl), account: principal });
  const confirm = async (hash: Hex) => {
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error(`Transaction ${hash} reverted`);
  };

  const allowance = await publicClient.readContract({
    address: tokenIn,
    abi: erc20Abi,
    functionName: 'allowance',
    args: [executor, router],
  });
  if (allowance < maxUint256 / 2n) {
    log('Approving the Uniswap router for the sell token');
    await confirm(
      await wallet.writeContract({
        chain: chain.chain,
        account: principal,
        address: tokenIn,
        abi: erc20Abi,
        functionName: 'approve',
        args: [router, maxUint256],
      }),
    );
  }

  const block = await publicClient.getBlock();
  const existing = await publicClient.readContract({
    address: deployment.agentMandate,
    abi: agentMandateAbi,
    functionName: 'getMandate',
    args: [agent, principal.address, router],
    blockNumber: block.number,
  });
  const now = Number(block.timestamp);
  if (existing.principal !== zeroAddress && !existing.revoked && now <= existing.validUntil) {
    log('A swap mandate for this agent is already active; leaving it as is');
    return;
  }

  const decimals = await publicClient.readContract({ address: tokenIn, abi: erc20Abi, functionName: 'decimals' });
  const uncapped = {
    capacity: UNLIMITED_CAPACITY,
    available: 0n,
    refillAmount: 0n,
    refillPeriod: 0,
    cumulativeUsed: 0n,
  };
  log('Granting the Uniswap swap mandate to the agent');
  await confirm(
    await wallet.writeContract({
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
          identityRef: demoIdentityRef(principal.address),
          target: router,
          actions: [
            {
              action: actionLabel(
                toFunctionSelector('exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))'),
              ),
              constraints: [
                { index: exactInputSingleWords.tokenIn, check: Check.EQUALS, value: addressWord(tokenIn) },
                { index: exactInputSingleWords.tokenOut, check: Check.EQUALS, value: addressWord(tokenOut) },
                { index: exactInputSingleWords.recipient, check: Check.EQUALS, value: addressWord(executor) },
              ],
            },
          ],
          limits: [
            {
              asset: tokenIn,
              direction: Direction.OUTFLOW,
              ...uncapped,
              maxTransactionValue: parseUnits(options.perSwapCap ?? '5000', decimals),
              maxCumulativeValue: parseUnits(options.cumulativeCap ?? '20000', decimals),
            },
            {
              asset: tokenOut,
              direction: Direction.INFLOW,
              ...uncapped,
              maxTransactionValue: maxUint256,
              maxCumulativeValue: maxUint256,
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
