import { createHash, timingSafeEqual } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import { getAddress, isAddress, type Address } from 'viem';
import { z } from 'zod';
import type { KaiEvent } from '@kai/shared';
import { transferPreviewSchema, type TransferPreview, type TransferTimeline } from '@kai/sim';
import { RunBusyError, type RunManager } from '../agent/runs.ts';
import type { MandateService } from '../chain/mandate.ts';
import type { EventBus } from '../events/bus.ts';
import { toJson } from '../json.ts';

export interface AppStatus {
  chainId: number;
  agent: Address | undefined;
  principal: Address | undefined;
  model: string;
  registry: Address | undefined;
  tokens: Record<string, Address>;
  enforcementDemo: boolean;
  /** Why runs are disabled, when they are. */
  disabledReason: string | undefined;
}

export interface AppDeps {
  bus: EventBus;
  runs: RunManager | undefined;
  mandate: MandateService | undefined;
  status: AppStatus;
  corsOrigin: string;
  runApiToken?: string;
  replayTransfers?: (preview: TransferPreview) => Promise<TransferTimeline>;
  /** SSE keep-alive interval. */
  heartbeatMs?: number;
}

const runRequestSchema = z.object({
  goal: z.string().trim().min(1).max(4000),
});

const json = (value: unknown, status = 200) =>
  new Response(toJson(value), { status, headers: { 'content-type': 'application/json' } });

const hashToken = (token: string) => createHash('sha256').update(token).digest();

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();
  app.use(
    '*',
    cors({
      origin: deps.corsOrigin,
      allowHeaders: ['Authorization', 'Content-Type', 'Last-Event-ID'],
      allowMethods: ['GET', 'POST', 'OPTIONS'],
    }),
  );
  const runTokenHash = deps.runApiToken ? hashToken(deps.runApiToken) : undefined;

  const authorizeJson = (c: Context): Response | undefined => {
    if (!runTokenHash) return json({ error: 'KAI_RUN_API_TOKEN is not set.' }, 503);
    const bearer = /^Bearer ([A-Za-z0-9._~-]+)$/i.exec(c.req.header('Authorization') ?? '')?.[1];
    if (!bearer || !timingSafeEqual(runTokenHash, hashToken(bearer))) {
      c.header('WWW-Authenticate', 'Bearer');
      return c.json({ error: 'A valid run API token is required.' }, 401);
    }
    const mediaType = c.req.header('Content-Type')?.split(';', 1)[0]?.trim().toLowerCase();
    if (mediaType !== 'application/json') {
      return json({ error: 'Content-Type must be application/json.' }, 415);
    }
    return undefined;
  };

  app.get('/health', () =>
    json({ ok: true, runsEnabled: deps.runs !== undefined && runTokenHash !== undefined, ...deps.status }),
  );

  app.get('/events', (c) => {
    const afterId = Number(c.req.query('afterId') ?? 0);
    const limit = c.req.query('limit') ? Number(c.req.query('limit')) : undefined;
    return json(deps.bus.history({ afterId, runId: c.req.query('runId'), limit }));
  });

  app.get('/events/stream', (c) =>
    streamSSE(c, async (stream) => {
      let lastSent = Number(c.req.header('Last-Event-ID') ?? c.req.query('afterId') ?? 0);
      const runId = c.req.query('runId');
      const queue: KaiEvent[] = [];
      let wake: (() => void) | undefined;
      let open = true;
      // Subscribe before replaying so no event falls between the replay and the live feed.
      const unsubscribe = deps.bus.subscribe((event) => {
        queue.push(event);
        wake?.();
      });
      stream.onAbort(() => {
        open = false;
        unsubscribe();
        wake?.();
      });
      const send = async (event: KaiEvent) => {
        if (Number(event.id) <= lastSent || (runId !== undefined && event.runId !== runId)) {
          return;
        }
        await stream.writeSSE({ id: event.id, data: toJson(event) });
        lastSent = Number(event.id);
      };
      for (const event of deps.bus.history({ afterId: lastSent, runId })) {
        await send(event);
      }
      while (open) {
        const next = queue.shift();
        if (next) {
          await send(next);
          continue;
        }
        const woke = await Promise.race([
          new Promise<boolean>((resolve) => (wake = () => resolve(true))),
          stream.sleep(deps.heartbeatMs ?? 15_000).then(() => false),
        ]);
        wake = undefined;
        if (!woke && open) {
          await stream.writeSSE({ event: 'ping', data: '' });
        }
      }
    }),
  );

  app.post('/runs', async (c) => {
    if (!deps.runs || !runTokenHash) {
      return json({ error: deps.status.disabledReason ?? 'Runs are disabled.' }, 503);
    }
    const denied = authorizeJson(c);
    if (denied) return denied;
    const body = runRequestSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) {
      return json({ error: z.prettifyError(body.error) }, 400);
    }
    try {
      return json(deps.runs.start(body.data.goal), 202);
    } catch (error) {
      if (error instanceof RunBusyError) {
        return json({ error: error.message, activeRunId: error.activeRunId }, 409);
      }
      throw error;
    }
  });

  let previewInProgress = false;
  app.post('/simulations/transfers', bodyLimit({ maxSize: 64 * 1024 }), async (c) => {
    const denied = authorizeJson(c);
    if (denied) return denied;
    if (!deps.replayTransfers) return json({ error: 'The transfer simulator is disabled.' }, 503);
    const request = transferPreviewSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!request.success) return json({ error: z.prettifyError(request.error) }, 400);
    if (previewInProgress) return json({ error: 'Another transfer preview is in progress.' }, 409);

    previewInProgress = true;
    try {
      return json(await deps.replayTransfers(request.data));
    } catch {
      return json({ error: 'The transfer simulator could not complete the preview.' }, 503);
    } finally {
      previewInProgress = false;
    }
  });

  app.get('/runs', () => json(deps.runs?.list() ?? []));

  app.get('/runs/:id', (c) => {
    const run = deps.runs?.get(c.req.param('id'));
    return run ? json(run) : json({ error: 'Run not found' }, 404);
  });

  app.get('/mandate', async (c) => {
    const target = c.req.query('target');
    const principal = c.req.query('principal') ?? deps.status.principal;
    const agent = c.req.query('agent') ?? deps.status.agent;
    if (!deps.mandate) {
      return json({ error: 'No RAMS registry is configured for this chain.' }, 503);
    }
    if (
      !target ||
      !principal ||
      !agent ||
      ![target, principal, agent].every((value) => isAddress(value, { strict: false }))
    ) {
      return json({ error: 'target, principal and agent must be addresses.' }, 400);
    }
    return json(
      await deps.mandate.getMandate({
        target: getAddress(target.toLowerCase()),
        principal: getAddress(principal.toLowerCase()),
        agent: getAddress(agent.toLowerCase()),
      }),
    );
  });

  app.onError((error) => json({ error: error.message }, 500));

  return app;
}
