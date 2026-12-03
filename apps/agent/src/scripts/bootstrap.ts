import { privateKeyToAccount } from 'viem/accounts';
import { getAddress, isAddress, type Address, type Hex } from 'viem';
import { bootstrapPrincipal, type BootstrapFeeLimits } from '../chain/bootstrap.ts';
import { createChainContext } from '../chain/clients.ts';
import { loadDeployments } from '../chain/deployments.ts';
import { loadConfig } from '../config.ts';

/**
 * Prepares the demo principal on KAI_CHAIN_ID. Env (apps/agent/.env): DEPLOYER_PRIVATE_KEY, PRINCIPAL_PRIVATE_KEY,
 * AGENT_PRIVATE_KEY, TREASURY_ADDRESS, plus KAI_RPC_URL for non-default RPCs.
 * On chains without EIP-7702 (e.g. Hedera Testnet), also set KAI_VAULT_ADDRESS (or deployment.kaiVault), and
 * optionally KAI_VAULT_ASSOCIATE_TOKENS, KAI_VAULT_FEE_CAP_PER_CALL and KAI_VAULT_FEE_BUDGET.
 */
const config = loadConfig();
const required = (name: string): string => {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is required`);
  }
  return value;
};

const parseAddressList = (raw: string | undefined, name: string): Address[] | undefined => {
  if (!raw?.trim()) {
    return undefined;
  }
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      if (!isAddress(entry)) {
        throw new Error(`${name} contains an invalid address: ${entry}`);
      }
      return getAddress(entry);
    });
};

const parseFeeLimits = (): BootstrapFeeLimits | undefined => {
  const capRaw = process.env.KAI_VAULT_FEE_CAP_PER_CALL?.trim();
  const budgetRaw = process.env.KAI_VAULT_FEE_BUDGET?.trim();
  if (!capRaw && !budgetRaw) {
    return undefined;
  }
  if (!capRaw || !budgetRaw) {
    throw new Error('Set both KAI_VAULT_FEE_CAP_PER_CALL and KAI_VAULT_FEE_BUDGET together');
  }
  if (!/^\d+$/.test(capRaw) || !/^\d+$/.test(budgetRaw)) {
    throw new Error('KAI_VAULT_FEE_CAP_PER_CALL and KAI_VAULT_FEE_BUDGET must be non-negative integers');
  }
  return { capPerCall: BigInt(capRaw), budget: BigInt(budgetRaw) };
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
const treasury = required('TREASURY_ADDRESS');
if (!isAddress(treasury)) {
  throw new Error('TREASURY_ADDRESS must be an address');
}
const rawVault = process.env.KAI_VAULT_ADDRESS?.trim() || deployment.kaiVault;
if (rawVault && !isAddress(rawVault)) {
  throw new Error('KAI_VAULT_ADDRESS must be an address');
}
const vaultAddress = rawVault ? getAddress(rawVault) : undefined;
const associateTokens = parseAddressList(process.env.KAI_VAULT_ASSOCIATE_TOKENS, 'KAI_VAULT_ASSOCIATE_TOKENS');
const feeLimits = parseFeeLimits();
const principal = privateKeyToAccount(required('PRINCIPAL_PRIVATE_KEY') as Hex);

const principalAddress = await bootstrapPrincipal({
  chain,
  rpcUrl: config.rpcUrl ?? chain.chain.rpcUrls.default.http[0] ?? '',
  deployment,
  deployer: privateKeyToAccount(required('DEPLOYER_PRIVATE_KEY') as Hex),
  principal,
  vaultAddress,
  associateTokens,
  feeLimits,
  agent: chain.agent.address,
  treasury: getAddress(treasury),
  rateLimitDemo: config.bootstrapRateLimitDemo,
  log: (message) => console.log(`- ${message}`),
});
console.log(`Done. Set PRINCIPAL_ADDRESS=${principalAddress} in apps/agent/.env`);
