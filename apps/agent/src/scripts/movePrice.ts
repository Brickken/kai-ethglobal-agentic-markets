import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { deploymentFile, moveEthPrice, readDeployment } from '../chain/fork.ts';
import { envFilePath, repoRoot } from '../config.ts';

/** Moves the ETH price of the running fork's USDC/WETH pool: pnpm fork:move-price <percent>, e.g. 5 or -10. */
const envFile = envFilePath();
if (existsSync(envFile)) process.loadEnvFile(envFile);

const percent = Number(process.argv[2]);
const rpcUrl = `http://127.0.0.1:${process.env.FORK_PORT?.trim() || '8545'}`;
const deployment = readDeployment(deploymentFile(join(repoRoot, 'contracts')));
if (!deployment.fork) throw new Error('contracts/deployments/31337.json is not a fork deployment: run pnpm fork first');

const { before, after } = await moveEthPrice({ rpcUrl, deployment, percent });
console.log(`ETH price in the USDC/WETH pool: ${before.toFixed(2)} -> ${after.toFixed(2)} USD`);
