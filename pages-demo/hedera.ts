import {
  createClient,
  custom,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  getFunctionSelector,
  isHex,
  maxUint256,
  parseUnits,
  zeroAddress,
  type Address,
  type Hex,
} from 'viem';
import { readContract } from 'viem/actions';
import deployment from '../contracts/deployments/296.json';
import { agentMandateAbi } from '../packages/shared/src/abi/generated/agentMandateAbi';
import { standaloneExecutorAbi } from '../packages/shared/src/abi/generated/standaloneExecutorAbi';
import {
  actionLabel,
  Check,
  Direction,
  mandateReasonDescriptions,
  mandateReasonFromIndex,
  NO_MANDATE_EXPIRY,
} from '../packages/shared/src/mandate';

// Public testnet identifiers from the recorded Hedera Treasury Transfer run.
const mirrorUrl = 'https://testnet.mirrornode.hedera.com/api/v1/contracts/call';
const executor = '0x14FAEFe6CB8e0DD3D4eBD87DEAec7525c20fC915';
// ECDSA alias of 0.0.11748186; the receipt displays the account's numeric EVM address.
const agent = '0xbc9141df52d427cec30eae97c4fff2ba31ce6fda';
const token = '0x0000000000000000000000000000000000B343e3';
const registry = deployment.agentMandate as Address;
const decimals = 6;
const transferAction = actionLabel(getFunctionSelector('transfer(address,uint256)'));

async function callMirrorNode(to: Address, data: Hex): Promise<Hex> {
  const response = await fetch(mirrorUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ to, data, block: 'latest', estimate: false }),
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error('Hedera Mirror Node rejected the read.');

  const payload: { result?: unknown } = await response.json();
  if (typeof payload?.result !== 'string' || !isHex(payload.result)) {
    throw new Error('Hedera Mirror Node returned invalid call data.');
  }
  return payload.result;
}

const client = createClient({
  transport: custom(
    {
      request({ method, params }) {
        if (method !== 'eth_call') throw new Error('Only read-only contract calls are supported.');
        const [{ to, data }] = params as readonly [{ to: Address; data: Hex }];
        return callMirrorNode(to, data);
      },
    },
    { retryCount: 0 },
  ),
});
const mandateContract = { abi: agentMandateAbi, address: registry } as const;

export function formatKusd(amount: bigint): string {
  if (amount === maxUint256) return 'Unlimited';
  const [whole = '0', fraction] = formatUnits(amount, decimals).split('.');
  const grouped = BigInt(whole).toLocaleString('en-US');
  return `${fraction ? `${grouped}.${fraction}` : grouped} KUSD`;
}

export async function loadMandate() {
  const executorContract = { abi: standaloneExecutorAbi, address: executor } as const;
  const [principal, executorRegistry] = await Promise.all([
    readContract(client, { ...executorContract, functionName: 'principal' }),
    readContract(client, { ...executorContract, functionName: 'rams' }),
  ]);
  if (executorRegistry.toLowerCase() !== registry.toLowerCase()) {
    throw new Error('The executor uses a different RAMS registry.');
  }

  const key = [agent, principal, token] as const;
  const [mandate, limits, constraints] = await Promise.all([
    readContract(client, { ...mandateContract, functionName: 'getMandate', args: key }),
    readContract(client, { ...mandateContract, functionName: 'getLimits', args: key }),
    readContract(client, { ...mandateContract, functionName: 'getConstraints', args: [...key, transferAction] }),
  ]);

  const outflow = limits.find(
    ({ asset, direction }) => asset.toLowerCase() === token.toLowerCase() && direction === Direction.OUTFLOW,
  );
  const recipientRule = constraints.find(({ index, check }) => index === 0 && check === Check.EQUALS);
  if (mandate.principal === zeroAddress || !outflow) throw new Error('Treasury mandate not found.');
  if (!recipientRule) throw new Error('Treasury recipient constraint not found.');

  const recipient = `0x${recipientRule.value.slice(-40)}` as Address;
  const remaining =
    outflow.maxCumulativeValue === maxUint256 ? maxUint256 : outflow.maxCumulativeValue - outflow.cumulativeUsed;
  const allowanceFraction =
    outflow.maxCumulativeValue === 0n ? 0 : Number((remaining * 10_000n) / outflow.maxCumulativeValue) / 10_000;
  return {
    key,
    recipient,
    perTransaction: outflow.maxTransactionValue,
    remaining,
    allowanceFraction,
    validUntil: mandate.validUntil,
  };
}

export type LiveMandate = Awaited<ReturnType<typeof loadMandate>>;

export function parseAmount(value: string) {
  const trimmed = value.trim();
  if (!/^\d{1,15}(?:\.\d{1,6})?$/.test(trimmed)) return null;
  const amount = parseUnits(trimmed, decimals);
  return amount > 0n ? amount : null;
}

export function formatExpiry(validUntil: number) {
  if (validUntil === NO_MANDATE_EXPIRY) return 'No expiry';
  return (
    new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(
      validUntil * 1000,
    ) + ' UTC'
  );
}

export async function checkMandate(mandate: Awaited<ReturnType<typeof loadMandate>>, amount: bigint) {
  const data = encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [mandate.recipient, amount] });
  const [allowed, verdict] = await readContract(client, {
    ...mandateContract,
    functionName: 'canExecute',
    args: [...mandate.key, transferAction, data, [{ asset: token, direction: Direction.OUTFLOW, amount }]],
  });
  const reason = mandateReasonFromIndex(verdict);
  return { allowed, reason, description: mandateReasonDescriptions[reason] };
}
