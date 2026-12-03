import { privateKeyToAccount } from 'viem/accounts';
import { getAddress, isAddress, type Hex } from 'viem';
import { bootstrapPrincipal } from '../chain/bootstrap.ts';
import { createChainContext } from '../chain/clients.ts';
import { loadDeployments } from '../chain/deployments.ts';
import { loadConfig } from '../config.ts';

/**
 * Prepares the demo principal on KAI_CHAIN_ID. Env (apps/agent/.env): DEPLOYER_PRIVATE_KEY, PRINCIPAL_PRIVATE_KEY,
 * AGENT_PRIVATE_KEY, TREASURY_ADDRESS, plus KAI_RPC_URL for non-default RPCs.
 */
const config = loadConfig();
const required = (name: string): string => {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is required`);
  }
  return value;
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
const principal = privateKeyToAccount(required('PRINCIPAL_PRIVATE_KEY') as Hex);

await bootstrapPrincipal({
  chain,
  rpcUrl: config.rpcUrl ?? chain.chain.rpcUrls.default.http[0] ?? '',
  deployment,
  deployer: privateKeyToAccount(required('DEPLOYER_PRIVATE_KEY') as Hex),
  principal,
  agent: chain.agent.address,
  treasury: getAddress(treasury),
  rateLimitDemo: config.bootstrapRateLimitDemo,
  log: (message) => console.log(`- ${message}`),
});
console.log(`Done. Set PRINCIPAL_ADDRESS=${principal.address} in apps/agent/.env`);
