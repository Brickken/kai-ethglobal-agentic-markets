import { defineConfig } from 'vitest/config';

// The on-chain suites deploy to the same contracts/deployments/31337.json, so their files run one at a time.
export default defineConfig({
  test: { fileParallelism: !(process.env.KAI_E2E || process.env.KAI_E2E_FORK_RPC_URL) },
});
