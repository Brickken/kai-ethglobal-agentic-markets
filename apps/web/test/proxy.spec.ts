import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET, POST } from '@/app/api/auth/[...all]/route';
import { readAgentHealth } from '@/server/agentReads';
import { withOperator } from '@/server/operatorRoute';

const { access, read, authHandler } = vi.hoisted(() => {
  vi.stubEnv('KAI_AGENT_BASE_URL', 'http://127.0.0.1:8787');
  vi.stubEnv('KAI_RUN_API_TOKEN', 'test-token');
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
});
