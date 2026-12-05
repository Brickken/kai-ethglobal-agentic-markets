import { TransferReplayError } from '@kai/sim';
import { describe, expect, it, vi } from 'vitest';
import { getAddress, parseUnits, toFunctionSelector, type Address } from 'viem';
import { actionLabel, addressWord, UNLIMITED_CAPACITY } from '@kai/shared';
import { createApp, type AppDeps, type AppStatus } from '../src/api/server.ts';
import { RunManager, type GoalRunner } from '../src/agent/runs.ts';
import { startIntervalTrigger } from '../src/agent/intervalTrigger.ts';
import type { MandateService } from '../src/chain/mandate.ts';
import type { TokenService } from '../src/chain/tokens.ts';
import { EventBus } from '../src/events/bus.ts';
import { createLogger, type Logger } from '../src/logger.ts';

const frontendOrigin = 'http://localhost:3000';
const runApiToken = 'test-fixture-token-for-local-api-only';
const auth = { Authorization: `Bearer ${runApiToken}` };
const agent = '0x00000000000000000000000000000000000000a1';
const principal = '0x00000000000000000000000000000000000000b2';
const status: AppStatus = {
  chainId: 31337,
  agent,
  principal,
  model: 'test',
  registry: undefined,
  tokens: {},
  enforcementDemo: false,
  disabledReason: undefined,
};

function setup(runner: GoalRunner, replayTransfers?: AppDeps['replayTransfers'], logger?: Logger) {
  const bus = new EventBus();
  const runs = new RunManager({
    runner,
    reconcilePending: async () => {},
    bus,
    logger: createLogger('silent'),
    identity: { agent, principal, chainId: 31337 },
  });
  const app = createApp({
    bus,
    runs,
    mandate: undefined,
    status,
    corsOrigin: frontendOrigin,
    runApiToken,
    replayTransfers,
    heartbeatMs: 50,
    ...(logger ? { logger } : {}),
  });
  return { app, bus, runs };
}

const post = (goal: unknown) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${runApiToken}` },
  body: JSON.stringify({ goal }),
});

describe('agent API', () => {
  it('reports health and status including the active skill', async () => {
    const { app } = setup({ run: async () => 'ok' });
    const body = await (await app.request('/health', { headers: auth })).json();
    expect(body).toMatchObject({
      ok: true,
      runsEnabled: true,
      chainId: 31337,
      agent,
      skill: null,
      intervalTrigger: { status: 'disabled' },
    });

    const withSkill = createApp({
      bus: new EventBus(),
      runs: undefined,
      mandate: undefined,
      runApiToken,
      corsOrigin: frontendOrigin,
      status: { ...status, skill: 'treasury-transfer' },
    });
    expect(await (await withSkill.request('/health', { headers: auth })).json()).toMatchObject({
      skill: 'treasury-transfer',
    });
  });

  it('requires authentication for reads and omits raw tool input from dashboard history', async () => {
    const { app, bus } = setup({ run: async () => 'ok' });
    bus.publish({ kind: 'tool_called', tool: 'transfer_token', input: { internal: 'private value' } });
    for (const path of ['/health', '/runs', '/runs/example', '/events', '/events/stream', '/mandate']) {
      expect((await app.request(path)).status).toBe(401);
    }
    const response = await app.request('/events', { headers: auth });
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toMatchObject([{ kind: 'tool_called', tool: 'transfer_token', input: null }]);
    expect(bus.history()).toMatchObject([{ input: { internal: 'private value' } }]);
  });

  it('rejects missing or invalid credentials and unsupported media types before starting a run', async () => {
    const { app, runs } = setup({ run: async () => 'ok' });
    const request = post('Move the funds');
    const withoutToken = await app.request('/runs', {
      ...request,
      headers: { 'content-type': 'application/json' },
    });
    expect(withoutToken.status).toBe(401);
    expect(withoutToken.headers.get('www-authenticate')).toBe('Bearer');
    expect(
      (
        await app.request('/runs', {
          ...request,
          headers: { ...request.headers, authorization: 'Bearer invalid' },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await app.request('/runs', {
          ...request,
          headers: { ...request.headers, 'content-type': 'application/octet-stream' },
        })
      ).status,
    ).toBe(415);
    expect(runs.list()).toEqual([]);
  });

  it('allows the configured UI origin to preflight a JSON request with a bearer token', async () => {
    const { app } = setup({ run: async () => 'ok' });
    const preflight = (origin: string) =>
      app.request('/runs', {
        method: 'OPTIONS',
        headers: {
          origin,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'authorization,content-type',
        },
      });
    const allowed = await preflight(frontendOrigin);
    expect(allowed.headers.get('access-control-allow-origin')).toBe(frontendOrigin);
    expect(allowed.headers.get('access-control-allow-headers')).toMatch(/Authorization/i);
    const denied = await preflight('https://other.example');
    expect(denied.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('serves an authenticated transfer preview without starting a live run', async () => {
    const recipient = '0x0000000000000000000000000000000000000020';
    const goal = 'Pay the treasury after the bucket refills.';
    const preview = {
      goal,
      allowedRecipient: recipient,
      initialBalance: '100',
      limits: { validForSeconds: 100, maxPerTransaction: '25', maxCumulative: '50', bucket: null },
      steps: [{ afterSeconds: 1, recipient, amount: '20' }],
    };
    const { app, runs, bus } = setup({ run: async () => 'ok' }, async (request) => {
      expect(request.initialBalance).toBe(100n);
      expect(request.steps[0]?.amount).toBe(20n);
      return { source: 'sim', goal: request.goal, fork: null, steps: [] };
    });
    const postPreview = { ...post(goal), body: JSON.stringify(preview) };
    expect(
      (
        await app.request('/simulations/transfers', {
          ...postPreview,
          headers: { 'content-type': 'application/json' },
        })
      ).status,
    ).toBe(401);
    expect(
      (await app.request('/simulations/transfers', { ...postPreview, body: JSON.stringify({ goal }) })).status,
    ).toBe(400);
    const response = await app.request('/simulations/transfers', postPreview);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ source: 'sim', goal, fork: null });
    expect(runs.list()).toEqual([]);
    expect(bus.history()).toEqual([]);
  });

  it('logs the preview failure phase without exposing the cause and releases the preview slot', async () => {
    const recipient = '0x0000000000000000000000000000000000000020';
    const preview = {
      goal: 'Pay the treasury.',
      allowedRecipient: recipient,
      initialBalance: '100',
      limits: { validForSeconds: 100, maxPerTransaction: '25', maxCumulative: '50', bucket: null },
      steps: [{ afterSeconds: 1, recipient, amount: '20' }],
    };
    const warn = vi.fn();
    const logger = { warn } as unknown as Logger;
    const replay = vi
      .fn<NonNullable<AppDeps['replayTransfers']>>()
      .mockRejectedValueOnce(new TransferReplayError('fork', new Error('test-provider-secret')))
      .mockResolvedValueOnce({ source: 'sim', goal: preview.goal, fork: null, steps: [] });
    const { app } = setup({ run: async () => 'ok' }, replay, logger);
    const request = { ...post(preview.goal), body: JSON.stringify(preview) };
    const failed = await app.request('/simulations/transfers', request);
    expect(failed.status).toBe(503);
    expect(await failed.json()).toEqual({ error: 'The transfer simulator could not complete the preview.' });
    expect(warn.mock.calls).toEqual([[{ phase: 'fork' }, 'transfer preview failed']]);
    expect((await app.request('/simulations/transfers', request)).status).toBe(200);
  });

  it('returns the original transaction hash with 409 and starts no goal while the receipt is pending', async () => {
    const run = vi.fn(async () => 'done');
    const { app, bus, runs } = setup({ run });
    const hash = `0x${'ab'.repeat(32)}` as const;
    bus.publish({ kind: 'tx_pending', chainId: 31337, hash, target: principal, action: '0x01' });

    const response = await app.request('/runs', post('Run once'));

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'TRANSACTION_PENDING', txHash: hash });
    expect(runs.list()).toEqual([]);
    expect(run).not.toHaveBeenCalled();
  });

  it('shares admission with the real interval trigger and skips ticks while pending or running', async () => {
    vi.useFakeTimers();
    const run = vi.fn(() => new Promise<string>(() => {}));
    const { app, bus, runs } = setup({ run });
    const hash = `0x${'ab'.repeat(32)}` as const;
    bus.publish({ kind: 'tx_pending', chainId: 31337, hash, target: principal, action: '0x01' });
    const trigger = startIntervalTrigger({
      runs,
      goal: 'Scheduled goal',
      intervalMs: 1000,
      logger: createLogger('silent'),
    });
    try {
      await vi.advanceTimersByTimeAsync(3000);
      const pending = await app.request('/runs', post('Run once while pending'));
      expect(pending.status).toBe(409);
      expect(await pending.json()).toMatchObject({ code: 'TRANSACTION_PENDING', txHash: hash });
      expect(runs.list()).toEqual([]);
      expect(run).not.toHaveBeenCalled();

      bus.publish({ kind: 'tx_confirmed', chainId: 31337, hash, blockNumber: '1', status: 'success' });
      await vi.advanceTimersByTimeAsync(1000);
      const admitted = runs.list()[0];
      expect(admitted).toMatchObject({ status: 'running', goal: 'Scheduled goal', source: 'interval' });
      const busy = await app.request('/runs', post('Run once while the trigger is running'));
      expect(busy.status).toBe(409);
      expect(await busy.json()).toMatchObject({ activeRunId: admitted?.id });
      await vi.advanceTimersByTimeAsync(3000);
      expect(run).toHaveBeenCalledTimes(1);
      expect(bus.history().filter((event) => event.kind === 'run_started')).toHaveLength(1);
    } finally {
      trigger.stop();
      vi.useRealTimers();
    }
  });

  it('reports the interval trigger schedule on /health after a delayed tick and until it stops', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-05T10:00:00.000Z'));
    const bus = new EventBus();
    const runs = new RunManager({
      runner: { run: async () => 'ok' },
      reconcilePending: async () => {},
      bus,
      logger: createLogger('silent'),
      identity: { agent, principal, chainId: 31337 },
    });
    const trigger = startIntervalTrigger({
      runs,
      goal: 'Scheduled goal',
      intervalMs: 60_000,
      logger: createLogger('silent'),
    });
    const app = createApp({
      bus,
      runs,
      mandate: undefined,
      status,
      corsOrigin: frontendOrigin,
      runApiToken,
      intervalTrigger: () => trigger.status(),
    });
    const health = async () => {
      const body = (await (await app.request('/health', { headers: auth })).json()) as { intervalTrigger: unknown };
      return body.intervalTrigger;
    };
    try {
      expect(await health()).toEqual({ status: 'enabled', intervalMs: 60_000, nextRunAt: '2026-12-05T10:01:00.000Z' });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await health()).toEqual({ status: 'enabled', intervalMs: 60_000, nextRunAt: '2026-12-05T10:02:00.000Z' });

      // Move the wall clock forward without delivering the missed interval callbacks.
      vi.setSystemTime(new Date('2026-12-05T10:06:00.000Z'));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await health()).toEqual({
        status: 'enabled',
        intervalMs: 60_000,
        nextRunAt: '2026-12-05T10:08:00.000Z',
      });

      trigger.stop();
      expect(await health()).toEqual({ status: 'disabled' });
    } finally {
      trigger.stop();
      vi.useRealTimers();
    }
  });

  it('starts a run, rejects a second one while busy, and records the lifecycle events', async () => {
    let release: (summary: string) => void = () => {};
    const { app, bus, runs } = setup({ run: () => new Promise((resolve) => (release = resolve)) });

    const started = await app.request('/runs', post('Rebalance the treasury'));
    expect(started.status).toBe(202);
    const { id } = (await started.json()) as { id: string };
    expect((await app.request('/runs', post('Another goal'))).status).toBe(409);

    release('Moved 100 kUSDC to the treasury.');
    await runs.wait(id);
    expect(await (await app.request(`/runs/${id}`, { headers: auth })).json()).toMatchObject({ status: 'completed' });
    expect(bus.history({ runId: id }).map((event) => event.kind)).toEqual(['run_started', 'run_completed']);
  });

  it('validates the goal and returns 503 when runs are disabled', async () => {
    const { app } = setup({ run: async () => 'ok' });
    expect((await app.request('/runs', post(''))).status).toBe(400);
    const disabled = createApp({
      bus: new EventBus(),
      runs: undefined,
      mandate: undefined,
      status: { ...status, disabledReason: 'AGENT_PRIVATE_KEY is not set.' },
      runApiToken,
      corsOrigin: frontendOrigin,
    });
    const response = await disabled.request('/runs', post('x'));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'AGENT_PRIVATE_KEY is not set.' });
  });

  it('replays history over SSE from Last-Event-ID, then streams live events', async () => {
    const { app, bus } = setup({ run: async () => 'ok' });
    bus.publish({ kind: 'thought', text: 'first' });
    bus.publish({ kind: 'thought', text: 'second' });
    const controller = new AbortController();
    const response = await app.request('/events/stream', {
      headers: { ...auth, 'Last-Event-ID': '1' },
      signal: controller.signal,
    });
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    setTimeout(() => bus.publish({ kind: 'thought', text: 'live' }), 20);
    while (!text.includes('id: 3')) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value);
    }
    controller.abort();
    expect(text).not.toContain('"first"');
    expect(text).toContain('id: 2');
    expect(text).toContain('id: 3');
    expect(text).not.toContain('"second"');
    expect(text).not.toContain('"live"');
  });

  it('guards /events and SSE replay against invalid afterId, Last-Event-ID and limit values', async () => {
    const { app, bus } = setup({ run: async () => 'ok' });
    bus.publish({ kind: 'thought', text: 'one' });
    bus.publish({ kind: 'thought', text: 'two' });

    expect((await app.request('/events?limit=0', { headers: auth })).status).toBe(400);
    expect((await app.request('/events?limit=-2', { headers: auth })).status).toBe(400);
    expect((await app.request('/events?limit=abc', { headers: auth })).status).toBe(400);

    const invalidAfter = await app.request('/events?afterId=abc&limit=1', { headers: auth });
    expect(invalidAfter.status).toBe(200);
    expect(await invalidAfter.json()).toMatchObject([{ id: '2', text: 'Agent is planning the next action.' }]);

    const controller = new AbortController();
    const response = await app.request('/events/stream', {
      headers: { ...auth, 'Last-Event-ID': 'not-a-number' },
      signal: controller.signal,
    });
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    while (!text.includes('id: 2')) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value);
    }
    controller.abort();
    expect(text).toContain('id: 1');
    expect(text).toContain('id: 2');
  });

  it('logs unhandled errors server-side and returns a generic 500 response', async () => {
    const errorLog = vi.fn();
    const logger = { error: errorLog } as unknown as Logger;
    const mandate = {
      getMandate: vi.fn(async () => {
        throw new Error('HTTP request failed: https://rpc.example/v2/secret-api-key');
      }),
    } as unknown as MandateService;
    const app = createApp({
      bus: new EventBus(),
      runs: undefined,
      mandate,
      logger,
      runApiToken,
      status,
      corsOrigin: frontendOrigin,
    });

    const response = await app.request(`/mandate?target=${agent}`, { headers: auth });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Internal server error.' });
    expect(errorLog).toHaveBeenCalledTimes(1);
  });

  it('rehydrates prior runs from persisted events on restart without blocking new runs', async () => {
    const bus = new EventBus();
    bus.publish({ kind: 'run_started', runId: 'done-1', chainId: 31337, goal: 'Rebalance', agent, principal });
    bus.publish({ kind: 'run_completed', runId: 'done-1', chainId: 31337, summary: 'Rebalanced.' });
    bus.publish({ kind: 'run_started', runId: 'interrupted-2', chainId: 31337, goal: 'Interrupted', agent, principal });

    const runs = new RunManager({
      runner: { run: async () => 'fresh' },
      reconcilePending: async () => {},
      bus,
      logger: createLogger('silent'),
      identity: { agent, principal, chainId: 31337 },
    });
    const app = createApp({
      bus,
      runs,
      mandate: undefined,
      status,
      corsOrigin: frontendOrigin,
      runApiToken,
    });

    const list = (await (await app.request('/runs', { headers: auth })).json()) as Array<{
      id: string;
      status: string;
    }>;
    expect(list).toMatchObject([
      { id: 'interrupted-2', status: 'failed', error: 'Agent run failed.' },
      { id: 'done-1', status: 'completed', summary: 'Rebalanced.' },
    ]);
    const started = await app.request('/runs', post('New goal after restart'));
    expect(started.status).toBe(202);
    const { id } = (await started.json()) as { id: string };
    await runs.wait(id);
  });

  it('enriches GET /mandate with on-chain treasury, cap formatting, remaining cumulative allowance and token balances', async () => {
    const token = getAddress('0x000000000000000000000000000000000006f89a');
    const treasury = getAddress('0x000000000000000000000000000000000000dEaD');
    const executor = getAddress('0x00000000000000000000000000000000000000c3');
    const transferAction = actionLabel(toFunctionSelector('transfer(address,uint256)'));
    const mandate = {
      getChainTimestamp: vi.fn(async () => 1_765_000_000),
      getMandate: vi.fn(async () => ({
        exists: true,
        agent: getAddress(agent),
        principal: getAddress(principal),
        target: token,
        validFrom: 0,
        validUntil: 2_000_000_000,
        revoked: false,
        agentFrozen: false,
        principalFrozen: false,
        actions: [
          {
            action: transferAction,
            selector: '0xa9059cbb',
            constraints: [{ index: 0, check: 'EQUALS', value: addressWord(treasury) }],
          },
        ],
        limits: [
          {
            asset: token,
            direction: 'OUTFLOW',
            maxTransactionValue: parseUnits('1000', 8),
            maxCumulativeValue: parseUnits('5000', 8),
            cumulativeUsed: parseUnits('100', 8),
            capacity: UNLIMITED_CAPACITY,
            available: 0n,
            refillAmount: 0n,
            refillPeriod: 0,
          },
        ],
      })),
    } as unknown as MandateService;
    const tokens = {
      info: vi.fn(async () => ({ address: token, symbol: 'hDEMO', decimals: 8 })),
      balanceOf: vi.fn(async (_t: Address, owner: Address) =>
        owner === executor ? parseUnits('1900', 8) : parseUnits('100', 8),
      ),
    } as unknown as TokenService;

    const app = createApp({
      bus: new EventBus(),
      runs: undefined,
      mandate,
      tokens,
      runApiToken,
      corsOrigin: frontendOrigin,
      status: { ...status, chainId: 296, executor, treasuryTransfer: { token, recipient: treasury } },
    });

    // Target defaults to treasuryTransfer.token when omitted.
    const response = await app.request('/mandate', { headers: auth });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      exists: true,
      chainTimestamp: 1_765_000_000,
      executor,
      treasury,
      token: {
        address: token,
        symbol: 'hDEMO',
        decimals: 8,
        executorBalance: parseUnits('1900', 8).toString(),
        executorBalanceFormatted: '1900',
        treasuryBalance: parseUnits('100', 8).toString(),
        treasuryBalanceFormatted: '100',
      },
      limits: [
        {
          assetSymbol: 'hDEMO',
          assetDecimals: 8,
          maxTransactionValue: parseUnits('1000', 8).toString(),
          maxTransactionValueFormatted: '1000',
          maxCumulativeValueFormatted: '5000',
          cumulativeUsedFormatted: '100',
          remainingCumulativeValue: parseUnits('4900', 8).toString(),
          remainingCumulativeValueFormatted: '4900',
        },
      ],
    });
  });

  it('lists every existing mandate of the agent on GET /mandates, labelled and deduplicated', async () => {
    const usdc = getAddress('0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48');
    const router = getAddress('0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45');
    const weth = getAddress('0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2');
    const view = (target: Address, exists: boolean) => ({
      exists,
      agent: getAddress(agent),
      principal: getAddress(principal),
      target,
      validFrom: 0,
      validUntil: 2_000_000_000,
      revoked: false,
      agentFrozen: false,
      principalFrozen: false,
      actions: [],
      limits: [],
    });
    const getMandate = vi.fn(async ({ target }: { target: Address }) => view(target, target !== weth));
    const app = createApp({
      bus: new EventBus(),
      runs: undefined,
      mandate: { getMandate } as unknown as MandateService,
      runApiToken,
      corsOrigin: frontendOrigin,
      status,
      mandateTargets: () => [
        { target: usdc, label: 'USDC' },
        { target: weth, label: 'WETH' },
        { target: router, label: 'Uniswap v3 SwapRouter02' },
        { target: usdc, label: 'USDC again' },
      ],
    });

    expect((await app.request('/mandates')).status).toBe(401);
    const response = await app.request('/mandates', { headers: auth });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { mandates: Array<{ label: string; target: string }> };
    expect(body.mandates.map(({ label, target }) => ({ label, target }))).toEqual([
      { label: 'USDC again', target: usdc },
      { label: 'Uniswap v3 SwapRouter02', target: router },
    ]);
    expect(getMandate).toHaveBeenCalledTimes(3);
  });

  it('exposes authenticated POST /audit/retry and redacts audit_failed errors in dashboard reads', async () => {
    const bus = new EventBus();
    const retryPending = vi.fn(async () => ({ attempted: 1, published: 1, failed: 0, remaining: 0 }));
    const audit = {
      topicId: '0.0.123456',
      topicExplorerUrl: 'https://hashscan.io/testnet/topic/0.0.123456',
      pendingCount: () => 1,
      retryPending,
    };
    const app = createApp({
      bus,
      runs: undefined,
      mandate: undefined,
      audit,
      runApiToken,
      corsOrigin: frontendOrigin,
      status,
    });

    bus.publish({
      kind: 'audit_failed',
      auditKey: 'tx:0x11',
      sourceEventId: '1',
      outcome: 'executed',
      topicId: '0.0.123456',
      attempts: 3,
      error: 'internal operator key or endpoint detail',
    });

    expect((await app.request('/audit/retry', { method: 'POST' })).status).toBe(401);
    const retryResp = await app.request('/audit/retry', { method: 'POST', headers: auth });
    expect(retryResp.status).toBe(200);
    expect(await retryResp.json()).toMatchObject({
      attempted: 1,
      published: 1,
      failed: 0,
      remaining: 0,
      topicId: '0.0.123456',
    });
    expect(retryPending).toHaveBeenCalledTimes(1);

    const health = await (await app.request('/health', { headers: auth })).json();
    expect(health).toMatchObject({
      hcs: { enabled: true, topicId: '0.0.123456', pendingCount: 1 },
    });

    const events = await (await app.request('/events', { headers: auth })).json();
    expect(events).toMatchObject([{ kind: 'audit_failed', error: 'HCS audit publication failed.' }]);
  });

  it('serves authenticated GET /runs/:id/evidence with judge verification checks', async () => {
    const { app, bus } = setup({ run: async () => 'ok' });
    const hashOk = `0x${'11'.repeat(32)}` as const;
    const hashRevert = `0x${'22'.repeat(32)}` as const;
    const token = getAddress('0x000000000000000000000000000000000006f89a');
    const treasury = getAddress('0x000000000000000000000000000000000000dEaD');

    expect((await app.request('/runs/missing/evidence', { headers: auth })).status).toBe(404);

    bus.publish({ kind: 'run_started', runId: 'ev-1', chainId: 296, goal: 'Demo run', agent, principal });
    bus.publish({
      kind: 'tx_confirmed',
      runId: 'ev-1',
      chainId: 296,
      hash: hashOk,
      blockNumber: '10',
      status: 'success',
      token,
      tokenSymbol: 'hDEMO',
      tokenDecimals: 8,
      recipient: treasury,
      amount: '10000000000',
      amountFormatted: '100',
      perTransactionCap: '100000000000',
      perTransactionCapFormatted: '1000',
      treasuryBalance: '10000000000',
      treasuryBalanceFormatted: '100',
    });
    bus.publish({
      kind: 'tx_confirmed',
      runId: 'ev-1',
      chainId: 296,
      hash: hashRevert,
      blockNumber: '11',
      status: 'reverted',
      token,
      tokenSymbol: 'hDEMO',
      tokenDecimals: 8,
      recipient: treasury,
      amount: '150000000000',
      amountFormatted: '1500',
      perTransactionCap: '100000000000',
      perTransactionCapFormatted: '1000',
      treasuryBalance: '10000000000',
      treasuryBalanceFormatted: '100',
    });
    bus.publish({
      kind: 'tx_blocked',
      runId: 'ev-1',
      chainId: 296,
      stage: 'onchain',
      target: token,
      action: '0xa9059cbb',
      reason: 'OVER_TX_CAP',
      reasonSource: 'onchain_revert_data',
      hash: hashRevert,
      token,
      tokenSymbol: 'hDEMO',
      tokenDecimals: 8,
      recipient: treasury,
      amount: '150000000000',
      amountFormatted: '1500',
      perTransactionCap: '100000000000',
      perTransactionCapFormatted: '1000',
      treasuryBalance: '10000000000',
      treasuryBalanceFormatted: '100',
    });
    bus.publish({
      kind: 'audit_published',
      runId: 'ev-1',
      chainId: 296,
      auditKey: `tx:${hashOk}`,
      sourceEventId: '2',
      outcome: 'executed',
      hash: hashOk,
      topicId: '0.0.123456',
      sequenceNumber: '1',
    });
    bus.publish({
      kind: 'audit_published',
      runId: 'ev-1',
      chainId: 296,
      auditKey: `tx:${hashRevert}`,
      sourceEventId: '4',
      outcome: 'reverted',
      hash: hashRevert,
      reason: 'OVER_TX_CAP',
      reasonSource: 'onchain_revert_data',
      topicId: '0.0.123456',
      sequenceNumber: '2',
    });

    const response = await app.request('/runs/ev-1/evidence', { headers: auth });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      readyForSubmission: true,
      runId: 'ev-1',
      authorized: { hash: hashOk, hcs: { topicId: '0.0.123456', sequenceNumber: '1' } },
      rejected: {
        hash: hashRevert,
        reason: 'OVER_TX_CAP',
        reasonSource: 'onchain_revert_data',
        hcs: { topicId: '0.0.123456', sequenceNumber: '2' },
      },
    });
  });
});
