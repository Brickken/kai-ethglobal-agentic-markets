import { agentMandateAbi } from '@kai/shared';
import {
  createPublicClient,
  createWalletClient,
  custom,
  defineChain,
  erc20Abi,
  isAddressEqual,
  TransactionReceiptNotFoundError,
  zeroAddress,
  zeroHash,
  type Address,
  type EIP1193Provider,
  type Hash,
} from 'viem';
import { nonzeroAddress, transferRules, type TransferDraft } from './mandateDraft';

export interface MandateConnection {
  chainId: number;
  registry: Address;
  agent: Address;
  principal: Address;
  referenceTarget?: Address;
}

function walletClients(expectedChainId: number) {
  const provider = (window as Window & { ethereum?: EIP1193Provider }).ethereum;
  if (!provider?.request) throw new Error('Open the dashboard in a browser with an EVM wallet.');
  const chain = defineChain({
    id: expectedChainId,
    name: 'Kai deployment',
    nativeCurrency: { name: 'Native currency', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [] } },
  });
  const transport = custom(provider, { retryCount: 0 });
  return {
    publicClient: createPublicClient({ chain, transport }),
    wallet: createWalletClient({ chain, transport }),
  };
}

export async function inspectTarget(chainId: number, input: string) {
  const target = nonzeroAddress(input);
  const { publicClient } = walletClients(chainId);
  if ((await publicClient.getChainId()) !== chainId) throw new Error(`Switch the wallet to chain ${chainId}.`);
  const bytecode = await publicClient.getCode({ address: target });
  if (!bytecode || bytecode === '0x') throw new Error('No contract is deployed at this address on the selected chain.');
  return target;
}

export async function readMandateReceipt(chainId: number, hash: Hash) {
  const { publicClient } = walletClients(chainId);
  if ((await publicClient.getChainId()) !== chainId) throw new Error(`Switch the wallet to chain ${chainId}.`);

  try {
    return await publicClient.getTransactionReceipt({ hash });
  } catch (failure) {
    if (failure instanceof TransactionReceiptNotFoundError) return undefined;
    throw failure;
  }
}

export async function grantTransferMandate(
  connection: MandateConnection,
  target: Address,
  draft: TransferDraft,
  onBroadcast: (hash: Hash) => void,
) {
  const { chainId, registry, referenceTarget, agent, principal } = connection;
  if (!referenceTarget)
    throw new Error('An existing mandate is required to resolve the principal’s compliance profile.');

  const { publicClient, wallet } = walletClients(chainId);
  const assertSigner = async (accounts: Address[]) => {
    if ((await wallet.getChainId()) !== chainId) throw new Error(`Switch the wallet to chain ${chainId}.`);
    if (!accounts[0] || !isAddressEqual(accounts[0], principal)) {
      throw new Error('Select the deployment’s principal in your wallet.');
    }
  };

  await assertSigner(await wallet.requestAddresses());
  const readMandate = (address: Address) =>
    publicClient.readContract({
      address: registry,
      abi: agentMandateAbi,
      functionName: 'getMandate',
      args: [agent, principal, address],
    });
  const [reference, existing, block, decimals] = await Promise.all([
    readMandate(referenceTarget),
    readMandate(target),
    publicClient.getBlock(),
    publicClient.readContract({ address: target, abi: erc20Abi, functionName: 'decimals' }),
  ]);
  if (reference.principal === zeroAddress || reference.complianceProvider === zeroAddress) {
    throw new Error('The agent’s reference mandate has no principal compliance profile.');
  }
  const hasUnrevokedMandate = existing.principal !== zeroAddress && !existing.revoked;
  if (hasUnrevokedMandate && existing.validUntil >= Number(block.timestamp)) {
    throw new Error('An active mandate already exists for this agent, principal and contract.');
  }
  const { actions, limits, ttlSeconds } = transferRules(draft, target, decimals);
  const { request } = await publicClient.simulateContract({
    account: principal,
    address: registry,
    abi: agentMandateAbi,
    functionName: 'grantMandate',
    args: [
      {
        agent,
        principal,
        target,
        actions,
        limits,
        validFrom: 0,
        validUntil: Number(block.timestamp) + ttlSeconds,
        complianceProvider: reference.complianceProvider,
        identityRef: reference.identityRef,
        metadata: zeroHash,
        deadline: BigInt(0),
      },
      '0x',
    ],
  });
  await assertSigner(await wallet.getAddresses());
  const hash = await wallet.writeContract(request);
  onBroadcast(hash);
  return publicClient.waitForTransactionReceipt({ hash, checkReplacement: false, timeout: 90_000 });
}
