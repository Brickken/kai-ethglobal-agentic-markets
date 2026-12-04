import { getAddress, isAddress } from 'viem';
import { hederaMirrorNodeUrl } from '@kai/shared';
import { createChainContext } from '../chain/clients.ts';
import { loadDeployments } from '../chain/deployments.ts';
import { HederaMirrorClient } from '../chain/hederaMirror.ts';
import { MandateService } from '../chain/mandate.ts';
import { checkTreasuryScenario } from '../chain/readiness.ts';
import { TokenService } from '../chain/tokens.ts';
import { loadConfig } from '../config.ts';

/**
 * Read-only readiness check for the two-transfer RAMS enforcement demo on KAI_CHAIN_ID.
 * Verifies network, token decimals, HTS relationships, fee & token balances, mandate expiry,
 * per-tx cap, remaining cumulative allowance, and rule isolation before filming or rehearsal.
 */
const config = loadConfig();
const deployment = loadDeployments(config.deploymentsDir).get(config.chainId);
if (!deployment) {
  throw new Error(`No deployment for chain ${config.chainId} in ${config.deploymentsDir}`);
}

const chain = createChainContext({
  chainId: config.chainId,
  rpcUrl: config.rpcUrl,
  agentPrivateKey: config.agentPrivateKey,
  executionDeployment: deployment,
});
if (!chain.agent) {
  throw new Error('AGENT_PRIVATE_KEY is required');
}
if (!config.principalAddress) {
  throw new Error('PRINCIPAL_ADDRESS is required');
}

const requiredAddress = (name: string) => {
  const value = process.env[name]?.trim();
  if (!value || !isAddress(value, { strict: false })) {
    throw new Error(`${name} must be a valid EVM address`);
  }
  return getAddress(value.toLowerCase());
};

const token = config.treasuryTransfer?.token ?? requiredAddress('KAI_DEMO_TOKEN');
const treasury = config.treasuryTransfer?.recipient ?? requiredAddress('TREASURY_ADDRESS');
const mirrorUrl = config.hederaMirrorNodeUrl ?? hederaMirrorNodeUrl(config.chainId);
const mirrorNode = mirrorUrl ? new HederaMirrorClient(mirrorUrl) : undefined;

const mandate = new MandateService(chain.publicClient, deployment.agentMandate);
const tokens = new TokenService(chain.publicClient, deployment.tokens);

const report = await checkTreasuryScenario({
  chain,
  deployment,
  mandate,
  tokens,
  agent: chain.agent.address,
  principal: config.principalAddress,
  token,
  treasury,
  authorizedAmount: process.env.KAI_DEMO_AUTHORIZED_AMOUNT?.trim() || '100',
  rejectedAmount: process.env.KAI_DEMO_REJECTED_AMOUNT?.trim() || '1500',
  mirrorNode,
});

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`Kai Scenario Readiness — ${report.chainName} (chainId ${report.chainId})`);
  console.log(`  Agent:     ${report.agent}`);
  console.log(`  Principal: ${report.principal}`);
  console.log(`  Executor:  ${report.executor ?? 'unresolved'}`);
  console.log(`  Treasury:  ${report.treasury}`);
  if (report.token) {
    console.log(`  Token:     ${report.token.symbol} (${report.token.address}, decimals=${report.token.decimals})`);
  }
  console.log('');
  for (const check of report.checks) {
    const tag = check.status === 'pass' ? '[PASS]' : check.status === 'warn' ? '[WARN]' : '[FAIL]';
    console.log(`${tag} ${check.name}: ${check.detail}`);
  }
  console.log('');
  console.log(report.ready ? 'Scenario is READY for execution.' : 'Scenario is NOT READY. Resolve [FAIL] items above.');
}

if (!report.ready) {
  process.exit(1);
}
