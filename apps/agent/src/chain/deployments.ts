import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deploymentSchema, type Deployment } from '@kai/shared';

/** Reads every contracts/deployments/<chainId>.json written by the Foundry deploy script. */
export function loadDeployments(dir: string): Map<number, Deployment> {
  const deployments = new Map<number, Deployment>();
  if (!existsSync(dir)) {
    return deployments;
  }
  for (const file of readdirSync(dir).filter((name) => /^\d+\.json$/.test(name))) {
    const deployment = deploymentSchema.parse(JSON.parse(readFileSync(join(dir, file), 'utf8')));
    deployments.set(deployment.chainId, deployment);
  }
  return deployments;
}
