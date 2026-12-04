import { privateKeyToAccount } from 'viem/accounts';
import { getAddress, isAddress, type Hex } from 'viem';
import { bootstrapPrincipal } from '../chain/bootstrap.ts';
import { createChainContext } from '../chain/clients.ts';
import { loadDeployments } from '../chain/deployments.ts';
import { loadConfig } from '../config.ts';

/**
 * Prepares the demo principal on KAI_CHAIN_ID. Env (apps/agent/.env): DEPLOYER_PRIVATE_KEY, PRINCIPAL_PRIVATE_KEY,
 * AGENT_PRIVATE_KEY, TREASURY_ADDRESS, KAI_DEMO_TOKEN, plus KAI_RPC_URL for non-default RPCs.
 * On chains without EIP-7702 (e.g. Hedera Testnet), KAI_EXECUTOR_FUND_AMOUNT funds the principal's StandaloneExecutor.
 */
const config = loadConfig();
const requiredAddress = (name: string) => {
  const value = process.env[name];
  if (!value || !isAddress(value)) {
    throw new Error(`${name} must be an address`);
  }
  return getAddress(value);
};
const requiredKey = (name: string) => {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is required`);
  }
  return privateKeyToAccount(value as Hex);
};

const deployment = loadDeployments(config.deploymentsDir).get(config.chainId);
if (!deployment) {
  throw new Error(`No deployment for chain ${config.chainId} in ${config.deploymentsDir}`);
}
const chain = createChainContext({
  chainId: config.chainId,
  rpcUrl: config.rpcUrl,
  agentPrivateKey: config.agentPrivateKey,
});
if (!chain.agent) {
  throw new Error('AGENT_PRIVATE_KEY is required');
}
const principal = requiredKey('PRINCIPAL_PRIVATE_KEY');

const executor = await bootstrapPrincipal({
  chain,
  rpcUrl: config.rpcUrl ?? chain.chain.rpcUrls.default.http[0] ?? '',
  deployment,
  deployer: requiredKey('DEPLOYER_PRIVATE_KEY'),
  principal,
  agent: chain.agent.address,
  token: requiredAddress('KAI_DEMO_TOKEN'),
  fundAmount: process.env.KAI_EXECUTOR_FUND_AMOUNT?.trim() || undefined,
  treasury: requiredAddress('TREASURY_ADDRESS'),
  perTransactionCap: process.env.KAI_PER_TX_CAP?.trim() || undefined,
  cumulativeCap: process.env.KAI_CUMULATIVE_CAP?.trim() || undefined,
  rateLimitDemo: config.bootstrapRateLimitDemo,
  log: (message) => console.log(`- ${message}`),
});
console.log(`Done. Set PRINCIPAL_ADDRESS=${principal.address} in apps/agent/.env. The agent acts through ${executor}.`);
