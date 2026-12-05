import 'server-only';

import { z } from 'zod';

const RPC_TIMEOUT_MS = 5_000;
const rpcUrl = z.url({ protocol: /^https?$/ }).safeParse(process.env.KAI_CHAIN_RPC_URL);
const hexQuantity = z.string().regex(/^0x[0-9a-f]+$/i);
const chainResult = z.object({ result: hexQuantity });
const blockResult = z.object({ result: z.object({ timestamp: hexQuantity }) });

async function callRpc(method: 'eth_chainId' | 'eth_getBlockByNumber', params: unknown[]) {
  if (!rpcUrl.success) return undefined;
  const response = await fetch(rpcUrl.data, {
    method: 'POST',
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    cache: 'no-store',
    redirect: 'error',
  });
  return response.ok ? response.json() : undefined;
}

export async function readChainTimestamp(expectedChainId: number) {
  if (!rpcUrl.success) return undefined;
  try {
    const [chain, block] = await Promise.all([
      callRpc('eth_chainId', []),
      callRpc('eth_getBlockByNumber', ['latest', false]),
    ]);
    const parsedChain = chainResult.safeParse(chain);
    const parsedBlock = blockResult.safeParse(block);
    if (!parsedChain.success || !parsedBlock.success) return undefined;
    if (Number(parsedChain.data.result) !== expectedChainId) return undefined;
    const timestamp = Number(parsedBlock.data.result.timestamp);
    return Number.isSafeInteger(timestamp) ? timestamp : undefined;
  } catch {
    return undefined;
  }
}
