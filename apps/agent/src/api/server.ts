import { createHash, timingSafeEqual } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import { getAddress, isAddress, type Address } from 'viem';
import { z } from 'zod';
import type { KaiEvent } from '@kai/shared';
import { TransferReplayError, transferPreviewSchema, type TransferPreview, type TransferTimeline } from '@kai/sim';
import { RunBusyError, RunPendingTransactionError, type RunManager, type RunRecord } from '../agent/runs.ts';
import type { MandateService } from '../chain/mandate.ts';
import type { EventBus } from '../events/bus.ts';
import { toJson } from '../json.ts';
import type { Logger } from '../logger.ts';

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
  logger?: Logger;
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

const parseNonNegativeInt = (raw: string | undefined): number => {
  if (!raw || !/^\d+$/.test(raw.trim())) {
    return 0;
  }
  const value = Number(raw.trim());
  return Number.isSafeInteger(value) ? value : 0;
};

const parsePositiveInt = (raw: string | undefined): { ok: true; value: number | undefined } | { ok: false } => {
  if (raw === undefined || raw === '') {
    return { ok: true, value: undefined };
  }
  if (!/^\d+$/.test(raw.trim())) {
    return { ok: false };
  }
  const value = Number(raw.trim());
  return Number.isSafeInteger(value) && value > 0 ? { ok: true, value } : { ok: false };
};

/** Keep the event envelope stable while omitting internal model reasoning and raw tool arguments. */
function dashboardEvent(event: KaiEvent): KaiEvent {
  switch (event.kind) {
    case 'thought':
      return { ...event, text: 'Agent is planning the next action.' };
    case 'tool_called':
      return { ...event, input: null };
    case 'run_failed':
      return { ...event, error: 'Agent run failed.' };
    default:
      return event;
  }
}

function dashboardRun(run: RunRecord): RunRecord {
  return run.error ? { ...run, error: 'Agent run failed.' } : run;
}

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

  const authorize = (c: Context): Response | undefined => {
    if (!runTokenHash) return json({ error: 'KAI_RUN_API_TOKEN is not set.' }, 503);
    const bearer = /^Bearer ([A-Za-z0-9._~-]+)$/i.exec(c.req.header('Authorization') ?? '')?.[1];
    if (!bearer || !timingSafeEqual(runTokenHash, hashToken(bearer))) {
      c.header('WWW-Authenticate', 'Bearer');
      return c.json({ error: 'A valid run API token is required.' }, 401);
    }
    return undefined;
  };

  app.use('*', async (c, next) => {
    const read = c.req.method === 'GET' || c.req.method === 'HEAD';
    if (read) {
      const denied = authorize(c);
      if (denied) return denied;
    }
    await next();
    if (read) c.header('Cache-Control', 'no-store');
  });

  const authorizeJson = (c: Context): Response | undefined => {
    const denied = authorize(c);
    if (denied) return denied;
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
    const afterId = parseNonNegativeInt(c.req.query('afterId'));
    const limit = parsePositiveInt(c.req.query('limit'));
    if (!limit.ok) {
      return json({ error: 'limit must be a positive integer.' }, 400);
    }
    return json(deps.bus.history({ afterId, runId: c.req.query('runId'), limit: limit.value }).map(dashboardEvent));
  });

  app.get('/events/stream', (c) =>
    streamSSE(c, async (stream) => {
      let lastSent = parseNonNegativeInt(c.req.header('Last-Event-ID') ?? c.req.query('afterId'));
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
        await stream.writeSSE({ id: event.id, data: toJson(dashboardEvent(event)) });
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
    const denied = authorizeJson(c);
    if (denied) return denied;
    if (!deps.runs) {
      return json({ error: deps.status.disabledReason ?? 'Runs are disabled.' }, 503);
    }
    const body = runRequestSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) {
      return json({ error: z.prettifyError(body.error) }, 400);
    }
    try {
      return json(await deps.runs.start(body.data.goal), 202);
    } catch (error) {
      if (error instanceof RunBusyError) {
        return json({ error: error.message, activeRunId: error.activeRunId }, 409);
      }
      if (error instanceof RunPendingTransactionError) {
        return json({ code: 'TRANSACTION_PENDING', error: error.message, txHash: error.hash }, 409);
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
    } catch (error) {
      // Forge and RPC errors can contain credentials and request data. Log only the failure phase.
      const phase = error instanceof TransferReplayError ? error.phase : 'unexpected';
      deps.logger?.warn({ phase }, 'transfer preview failed');
      return json({ error: 'The transfer simulator could not complete the preview.' }, 503);
    } finally {
      previewInProgress = false;
    }
  });

  app.get('/runs', () => json((deps.runs?.list() ?? []).map(dashboardRun)));

  app.get('/runs/:id', (c) => {
    const run = deps.runs?.get(c.req.param('id'));
    return run ? json(dashboardRun(run)) : json({ error: 'Run not found' }, 404);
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

  app.onError((error, c) => {
    deps.logger?.error({ err: error, method: c.req.method, path: c.req.path }, 'unhandled request error');
    return json({ error: 'Internal server error.' }, 500);
  });

  return app;
}
