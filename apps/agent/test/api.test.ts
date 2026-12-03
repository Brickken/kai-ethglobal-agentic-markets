import { describe, expect, it } from 'vitest';
import { createApp, type AppStatus } from '../src/api/server.ts';
import { RunManager, type GoalRunner } from '../src/agent/runs.ts';
import { EventBus } from '../src/events/bus.ts';
import { createLogger } from '../src/logger.ts';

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

function setup(runner: GoalRunner) {
  const bus = new EventBus();
  const runs = new RunManager({
    runner,
    bus,
    logger: createLogger('silent'),
    identity: { agent, principal, chainId: 31337 },
  });
  const app = createApp({ bus, runs, mandate: undefined, status, corsOrigin: '*', heartbeatMs: 50 });
  return { app, bus, runs };
}

const post = (goal: unknown) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ goal }),
});

describe('agent API', () => {
  it('reports health and status', async () => {
    const { app } = setup({ run: async () => 'ok' });
    const body = await (await app.request('/health')).json();
    expect(body).toMatchObject({ ok: true, runsEnabled: true, chainId: 31337, agent });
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
    expect(await (await app.request(`/runs/${id}`)).json()).toMatchObject({ status: 'completed' });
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
      corsOrigin: '*',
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
      headers: { 'Last-Event-ID': '1' },
      signal: controller.signal,
    });
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    setTimeout(() => bus.publish({ kind: 'thought', text: 'live' }), 20);
    while (!text.includes('"live"')) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value);
    }
    controller.abort();
    expect(text).not.toContain('"first"');
    expect(text).toContain('id: 2');
    expect(text).toContain('"second"');
    expect(text).toContain('"live"');
  });
});
