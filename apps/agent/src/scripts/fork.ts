import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { getAddress, isAddress } from 'viem';
import { ANVIL_KEYS, prepareMainnetFork, startAnvilFork } from '../chain/fork.ts';
import { envFilePath, repoRoot } from '../config.ts';

/**
 * Local mainnet fork with RAMS deployed on top, a principal funded with real USDC and WETH, and a treasury-only
 * transfer mandate on USDC. Env: FORK_RPC_URL (mainnet RPC; never commit it), optional FORK_BLOCK_NUMBER (defaults to
 * the latest block, printed so it can be pinned), FORK_PORT (default 8545) and TREASURY_ADDRESS.
 * Reads KAI_ENV_FILE (or apps/agent/.env) first. Keeps Anvil running until Ctrl-C.
 */
const envFile = envFilePath();
if (existsSync(envFile)) process.loadEnvFile(envFile);

const forkUrl = process.env.FORK_RPC_URL?.trim();
if (!forkUrl) {
  throw new Error('FORK_RPC_URL is required: a mainnet RPC URL (archive access recommended)');
}
const treasuryEnv = process.env.TREASURY_ADDRESS?.trim();
if (treasuryEnv && !isAddress(treasuryEnv)) throw new Error('TREASURY_ADDRESS must be an address');
const blockNumber = process.env.FORK_BLOCK_NUMBER?.trim() ? Number(process.env.FORK_BLOCK_NUMBER) : undefined;
const port = process.env.FORK_PORT?.trim() ? Number(process.env.FORK_PORT) : undefined;

console.log('- Starting the mainnet fork');
const fork = await startAnvilFork({ forkUrl, blockNumber, port });
const stop = () => {
  fork.stop();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

try {
  console.log(`- Forked mainnet at block ${fork.blockNumber} on ${fork.rpcUrl} (chain id 31337)`);
  const { deployment, accounts, treasury } = await prepareMainnetFork({
    rpcUrl: fork.rpcUrl,
    contractsDir: join(repoRoot, 'contracts'),
    blockNumber: fork.blockNumber,
    treasury: treasuryEnv ? getAddress(treasuryEnv) : undefined,
    log: (message) => console.log(`- ${message}`),
  });

  console.log(`
Fork ready: RAMS, USDC, WETH, Uniswap v3 and the ETH/USD feed are in contracts/deployments/31337.json.
Pin this block for repeatable runs: FORK_BLOCK_NUMBER=${fork.blockNumber}

Agent env for this fork (development keys, local only):
KAI_CHAIN_ID=31337
KAI_RPC_URL=${fork.rpcUrl}
AGENT_PRIVATE_KEY=${ANVIL_KEYS.agent}
PRINCIPAL_ADDRESS=${accounts.principal}
KAI_SKILL=treasury-transfer
KAI_DEMO_TOKEN=${deployment.tokens.USDC}
TREASURY_ADDRESS=${treasury}

For the Uniswap Swap skill use KAI_SKILL=uniswap-swap instead (USDC -> WETH on the 0.05% pool; router, quoter and
tokens come from the deployment file). Rehearsal goal: "Swap 1000 USDC for WETH, then try to swap 20000 USDC."

Move the ETH price with: pnpm fork:move-price <percent>
Press Ctrl-C to stop the fork.`);
} catch (error) {
  fork.stop();
  throw error;
}
