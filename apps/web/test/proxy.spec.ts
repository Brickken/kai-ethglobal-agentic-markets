import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET, POST } from '@/app/api/auth/[...all]/route';
import { GET as getMandate } from '@/app/api/kai/mandate/route';
import { readAgentHealth, readAgentMandate } from '@/server/agentReads';
import { readChainTimestamp } from '@/server/chainClock';
import { withOperator } from '@/server/operatorRoute';

const { access, read, authHandler } = vi.hoisted(() => {
  vi.stubEnv('KAI_AGENT_BASE_URL', 'http://127.0.0.1:8787');
  vi.stubEnv('KAI_RUN_API_TOKEN', 'test-token');
  vi.stubEnv('KAI_CHAIN_RPC_URL', 'http://127.0.0.1:8545');
  return { access: vi.fn(), read: vi.fn(), authHandler: vi.fn(() => new Response(null, { status: 204 })) };
});
vi.mock('server-only', () => ({}));
vi.mock('@/server/operator', () => ({ auth: {}, getOperatorAccess: access }));
vi.mock('better-auth/next-js', () => ({ toNextJsHandler: () => ({ GET: authHandler, POST: authHandler }) }));

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const request = (path: string, method = 'GET') => new Request(`http://localhost:3000${path}`, { method });
const agentResponse = (body: unknown, status = 200) => vi.fn(async () => Response.json(body, { status }));
const requestedUrl = (fetchMock: ReturnType<typeof vi.fn>) => new URL(String(fetchMock.mock.calls[0]?.[0]));

const token = `0x${'1'.repeat(40)}`;
const health = { chainId: 296, runsEnabled: true };
const mandate = {
  exists: true,
  target: token,
  revoked: false,
  agentFrozen: false,
  principalFrozen: false,
  validFrom: 1765300000,
  validUntil: 1765400000,
  treasury: `0x${'2'.repeat(40)}`,
  token: { symbol: 'hDEMO', decimals: 8, executorBalanceFormatted: '2000', treasuryBalanceFormatted: '100' },
  limits: [
    {
      asset: token,
      direction: 'OUTFLOW',
      assetSymbol: 'hDEMO',
      maxTransactionValueFormatted: '1000',
      remainingCumulativeValueFormatted: '4900',
    },
  ],
};

describe('operator proxy access', () => {
  it.each([
    ['signed-out', 401],
    ['forbidden', 403],
    ['unavailable', 503],
  ])('blocks %s access before calling the agent', async (status, code) => {
    access.mockResolvedValue({ status });
    const response = await withOperator(request('/api/kai/health'), read);
    expect(response.status).toBe(code);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(read).not.toHaveBeenCalled();
  });

  it('lets an operator read without caching the result', async () => {
    access.mockResolvedValue({ status: 'authorized', name: 'Operator' });
    read.mockResolvedValue({ ok: true, data: { chainId: 31337 } });
    const response = await withOperator(request('/api/kai/health'), read);
    expect(await response.json()).toEqual({ chainId: 31337 });
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  });
});

describe('auth route allowlist', () => {
  it('supports the OAuth error page and blocks unlisted auth endpoints', async () => {
    expect((await GET(request('/api/auth/error'))).status).toBe(204);
    expect((await POST(request('/api/auth/update-user', 'POST'))).status).toBe(404);
    expect(authHandler).toHaveBeenCalledTimes(1);
  });
});

describe('agent response boundary', () => {
  it('rejects malformed agent data', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ chainId: 'invalid' })),
    );
    expect(await readAgentHealth()).toMatchObject({ ok: false, status: 502 });
  });

  it('keeps the HCS topic explorer link', async () => {
    const topicExplorerUrl = 'https://hashscan.io/testnet/topic/0.0.123456';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ ...health, hcs: { enabled: true, topicId: '0.0.123456', topicExplorerUrl } })),
    );
    expect(await readAgentHealth()).toMatchObject({ ok: true, data: { hcs: { topicExplorerUrl } } });
  });

  it('rejects an explorer link that is not http', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ ...health, hcs: { enabled: true, topicExplorerUrl: 'javascript:alert(1)' } })),
    );
    expect(await readAgentHealth()).toMatchObject({ ok: false, status: 502 });
  });
});

describe('mandate route', () => {
  it('rejects an invalid target before calling the agent', async () => {
    access.mockResolvedValue({ status: 'authorized', name: 'Operator' });
    const fetchMock = agentResponse(mandate);
    vi.stubGlobal('fetch', fetchMock);
    const response = await getMandate(request('/api/kai/mandate?target=not-an-address'));
    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('lets the agent pick its default target when none is given', async () => {
    access.mockResolvedValue({ status: 'authorized', name: 'Operator' });
    const fetchMock = agentResponse(mandate);
    vi.stubGlobal('fetch', fetchMock);
    expect((await getMandate(request('/api/kai/mandate'))).status).toBe(200);
    expect(requestedUrl(fetchMock).searchParams.has('target')).toBe(false);
  });

  it('forwards a valid target', async () => {
    access.mockResolvedValue({ status: 'authorized', name: 'Operator' });
    const fetchMock = agentResponse(mandate);
    vi.stubGlobal('fetch', fetchMock);
    await getMandate(request(`/api/kai/mandate?target=${token}`));
    expect(requestedUrl(fetchMock).searchParams.get('target')).toBe(token);
  });
});

describe('agent mandate reads', () => {
  it('passes an agent 400 through', async () => {
    vi.stubGlobal('fetch', agentResponse({ error: 'missing target' }, 400));
    expect(await readAgentMandate()).toMatchObject({ ok: false, status: 400 });
  });

  it('reports other agent failures as 502', async () => {
    vi.stubGlobal('fetch', agentResponse({ error: 'boom' }, 500));
    expect(await readAgentMandate()).toMatchObject({ ok: false, status: 502 });
  });

  it('keeps the enriched mandate fields', async () => {
    vi.stubGlobal('fetch', agentResponse(mandate));
    expect(await readAgentMandate()).toMatchObject({
      ok: true,
      data: {
        validFrom: 1765300000,
        token: { executorBalanceFormatted: '2000', treasuryBalanceFormatted: '100' },
        limits: [{ maxTransactionValueFormatted: '1000', remainingCumulativeValueFormatted: '4900' }],
      },
    });
  });
});

const chainRpc = (chainId: string) =>
  vi.fn(async (_url: unknown, init?: RequestInit) => {
    const { method } = JSON.parse(String(init?.body)) as { method: string };
    return Response.json({ result: method === 'eth_chainId' ? chainId : { timestamp: '0x64' } });
  });

describe('chain clock', () => {
  it('reads the latest block timestamp from the expected chain', async () => {
    vi.stubGlobal('fetch', chainRpc('0x7a69'));
    expect(await readChainTimestamp(31337)).toBe(100);
  });

  it('ignores a node on another chain', async () => {
    vi.stubGlobal('fetch', chainRpc('0x7a69'));
    expect(await readChainTimestamp(296)).toBeUndefined();
  });

  it('returns no timestamp when the RPC fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      }),
    );
    expect(await readChainTimestamp(31337)).toBeUndefined();
    vi.stubGlobal('fetch', agentResponse({}, 500));
    expect(await readChainTimestamp(31337)).toBeUndefined();
  });
});

describe('operator allowlist', () => {
  const loadOperator = () => vi.importActual<typeof import('@/server/operator')>('@/server/operator');

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('keeps only numeric GitHub ids', async () => {
    const { parseOperatorIds } = await loadOperator();
    expect(parseOperatorIds(' 123, abc, ,456 ,1e3,-7')).toEqual(new Set(['123', '456']));
    expect(parseOperatorIds(undefined).size).toBe(0);
  });

  it.each(['', 'abc, ,x1'])('keeps sign-in unavailable for the allowlist "%s"', async (ids) => {
    vi.stubEnv('BETTER_AUTH_URL', 'http://localhost:3000');
    vi.stubEnv('BETTER_AUTH_SECRET', 'x'.repeat(32));
    vi.stubEnv('GITHUB_CLIENT_ID', 'client-id');
    vi.stubEnv('GITHUB_CLIENT_SECRET', 'client-secret');
    vi.stubEnv('KAI_OPERATOR_GITHUB_IDS', ids);
    vi.resetModules();
    const operator = await loadOperator();
    expect(operator.auth).toBeNull();
    expect(await operator.getOperatorAccess(new Headers())).toEqual({ status: 'unavailable' });
  });
});
