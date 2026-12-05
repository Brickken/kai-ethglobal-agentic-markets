import { createHash, timingSafeEqual } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import { formatUnits, getAddress, isAddress, maxUint256, toFunctionSelector, type Address } from 'viem';
import { z } from 'zod';
import { FORECAST_LENSES, SIZING_POLICIES, type ForecastSnapshot } from '@kai/forecast';
import type { KaiEvent } from '@kai/shared';
import { TransferReplayError, transferPreviewSchema, type TransferPreview, type TransferTimeline } from '@kai/sim';
import type { IntervalTriggerStatus } from '../agent/intervalTrigger.ts';
import { RunBusyError, RunPendingTransactionError, type RunManager, type RunRecord } from '../agent/runs.ts';
import type { TreasuryTransferConfig } from '../agent/skills/treasuryTransfer.ts';
import { collectDemoEvidence } from '../audit/evidence.ts';
import type { HcsAuditService } from '../audit/hcs.ts';
import type { MandateService, MandateView } from '../chain/mandate.ts';
import type { TokenService } from '../chain/tokens.ts';
import type { EventBus } from '../events/bus.ts';
import {
  forecastOutlook,
  snapshotSummary,
  swapPreviewInput,
  swapPreviewResult,
  type LiveMarket,
} from '../forecast/outlook.ts';
import { toJson } from '../json.ts';
import type { Logger } from '../logger.ts';

export interface AppStatus {
  chainId: number;
  agent: Address | undefined;
  principal: Address | undefined;
  executor?: Address | undefined;
  model: string;
  registry: Address | undefined;
  tokens: Record<string, Address>;
  skill?: 'treasury-transfer' | 'uniswap-swap' | null | undefined;
  treasuryTransfer?: TreasuryTransferConfig | undefined;
  uniswapSwap?: { router: Address; tokenIn: Address; tokenOut: Address; fee: number } | undefined;
  hcs?:
    | {
        enabled: boolean;
        topicId?: string | undefined;
        topicExplorerUrl?: string | undefined;
      }
    | undefined;
  enforcementDemo: boolean;
  /** Why runs are disabled, when they are. */
  disabledReason: string | undefined;
}

export interface AppDeps {
  bus: EventBus;
  runs: RunManager | undefined;
  mandate: MandateService | undefined;
  tokens?: TokenService | undefined;
  audit?: Pick<HcsAuditService, 'retryPending' | 'pendingCount' | 'topicId' | 'topicExplorerUrl'> | undefined;
  status: AppStatus;
  corsOrigin: string;
  logger?: Logger;
  runApiToken?: string;
  replayTransfers?: (preview: TransferPreview) => Promise<TransferTimeline>;
  /** Live schedule state; absent when no interval trigger is configured. */
  intervalTrigger?: () => IntervalTriggerStatus;
  /** Contracts the agent may hold a mandate on (tokens, venues), listed by GET /mandates. */
  mandateTargets?: () => Array<{ target: Address; label: string }>;
  /** Committed forecast snapshots and the live market they are compared with (GET /forecasts). */
  forecasts?:
    | {
        snapshots: () => ForecastSnapshot[];
        live: () => Promise<LiveMarket>;
        /** Recipient of the replayed swap outflows in POST /forecasts/preview: the Uniswap router. */
        previewRecipient: Address;
      }
    | undefined;
  /** SSE keep-alive interval. */
  heartbeatMs?: number;
}

const TRANSFER_SELECTOR = toFunctionSelector('transfer(address,uint256)').toLowerCase();

const wholeUsdc = z.number().int().positive().max(1_000_000_000);
const forecastPreviewSchema = z.strictObject({
  snapshotId: z
    .string()
    .regex(/^[a-z0-9-]+$/)
    .max(60),
  lens: z.enum(FORECAST_LENSES),
  sizing: z.enum(SIZING_POLICIES).default('tight'),
  /** Replay with these limits instead of the ones suggested from the forecast. Whole USDC. */
  limits: z.strictObject({ maxPerSwap: wholeUsdc, maxCumulative: wholeUsdc }).optional(),
});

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
    case 'audit_failed':
      return { ...event, error: 'HCS audit publication failed.' };
    default:
      return event;
  }
}

function dashboardRun(run: RunRecord): RunRecord {
  return run.error ? { ...run, error: 'Agent run failed.' } : run;
}

/** Extracts the on-chain allowed transfer recipient (word 0 EQUALS constraint) when present. */
function extractOnchainTreasury(view: MandateView): Address | undefined {
  const transferAction = view.actions.find((item) => item.selector.toLowerCase() === TRANSFER_SELECTOR);
  const recipientConstraint = transferAction?.constraints.find((rule) => rule.index === 0 && rule.check === 'EQUALS');
  if (!recipientConstraint || !/^0x0{24}[0-9a-fA-F]{40}$/.test(recipientConstraint.value)) {
    return undefined;
  }
  return getAddress(`0x${recipientConstraint.value.slice(-40).toLowerCase()}`);
}

async function enrichMandateView(
  view: MandateView,
  deps: Pick<AppDeps, 'tokens' | 'status' | 'mandate'>,
): Promise<Record<string, unknown>> {
  const treasury = extractOnchainTreasury(view);
  const chainTimestamp =
    typeof deps.mandate?.getChainTimestamp === 'function'
      ? await deps.mandate.getChainTimestamp().catch(() => undefined)
      : undefined;
  const limits = await Promise.all(
    view.limits.map(async (limit) => {
      const remainingCumulativeValue =
        limit.maxCumulativeValue === maxUint256
          ? null
          : limit.maxCumulativeValue > limit.cumulativeUsed
            ? limit.maxCumulativeValue - limit.cumulativeUsed
            : 0n;
      const info = await deps.tokens?.info(limit.asset).catch(() => undefined);
      const formatMaybe = (value: bigint | null) =>
        value === null ? null : info ? formatUnits(value, info.decimals) : undefined;
      return {
        ...limit,
        remainingCumulativeValue,
        ...(info
          ? {
              assetSymbol: info.symbol,
              assetDecimals: info.decimals,
              maxTransactionValueFormatted:
                limit.maxTransactionValue === maxUint256 ? null : formatUnits(limit.maxTransactionValue, info.decimals),
              maxCumulativeValueFormatted:
                limit.maxCumulativeValue === maxUint256 ? null : formatUnits(limit.maxCumulativeValue, info.decimals),
              cumulativeUsedFormatted: formatUnits(limit.cumulativeUsed, info.decimals),
              remainingCumulativeValueFormatted: formatMaybe(remainingCumulativeValue),
            }
          : {}),
      };
    }),
  );

  let token: Record<string, unknown> | undefined;
  if (deps.tokens && view.exists) {
    const info = await deps.tokens.info(view.target).catch(() => undefined);
    if (info) {
      const balanceOwner = deps.status.executor ?? view.principal;
      const treasuryOwner = treasury ?? deps.status.treasuryTransfer?.recipient;
      const [executorBalance, treasuryBalance] = await Promise.all([
        deps.tokens.balanceOf(view.target, balanceOwner).catch(() => undefined),
        treasuryOwner
          ? deps.tokens.balanceOf(view.target, treasuryOwner).catch(() => undefined)
          : Promise.resolve(undefined),
      ]);
      token = {
        address: info.address,
        symbol: info.symbol,
        decimals: info.decimals,
        ...(executorBalance !== undefined
          ? {
              executorBalance,
              executorBalanceFormatted: formatUnits(executorBalance, info.decimals),
            }
          : {}),
        ...(treasuryBalance !== undefined
          ? {
              treasuryBalance,
              treasuryBalanceFormatted: formatUnits(treasuryBalance, info.decimals),
            }
          : {}),
      };
    }
  }

  return {
    ...view,
    limits,
    ...(chainTimestamp !== undefined ? { chainTimestamp } : {}),
    ...(deps.status.executor ? { executor: deps.status.executor } : {}),
    ...(treasury ? { treasury } : {}),
    ...(token ? { token } : {}),
  };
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
    json({
      ok: true,
      runsEnabled: deps.runs !== undefined && runTokenHash !== undefined,
      ...deps.status,
      skill: deps.status.skill ?? null,
      intervalTrigger: deps.intervalTrigger?.() ?? { status: 'disabled' },
      ...(deps.audit
        ? {
            hcs: {
              enabled: true,
              topicId: deps.audit.topicId,
              topicExplorerUrl: deps.audit.topicExplorerUrl,
              pendingCount: deps.audit.pendingCount(),
            },
          }
        : {}),
    }),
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

  app.post('/audit/retry', async (c) => {
    const denied = authorize(c);
    if (denied) return denied;
    if (!deps.audit) {
      return json({ error: 'HCS audit trail is not configured.' }, 503);
    }
    const summary = await deps.audit.retryPending();
    return json({
      ...summary,
      topicId: deps.audit.topicId,
      ...(deps.audit.topicExplorerUrl ? { topicExplorerUrl: deps.audit.topicExplorerUrl } : {}),
    });
  });

  app.get('/forecasts', async () => {
    if (!deps.forecasts) return json({ error: 'No forecast snapshots are configured.' }, 503);
    const snapshots = deps.forecasts.snapshots();
    const live = await deps.forecasts.live();
    return json({
      outlook: forecastOutlook(snapshots, live),
      snapshots: snapshots.map((snapshot) => ({ ...snapshot, summary: snapshotSummary(snapshot) })),
    });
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

  app.post('/forecasts/preview', bodyLimit({ maxSize: 16 * 1024 }), async (c) => {
    const denied = authorizeJson(c);
    if (denied) return denied;
    if (!deps.forecasts) return json({ error: 'No forecast snapshots are configured.' }, 503);
    if (!deps.replayTransfers) return json({ error: 'The transfer simulator is disabled.' }, 503);
    const request = forecastPreviewSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!request.success) return json({ error: z.prettifyError(request.error) }, 400);
    const snapshot = deps.forecasts.snapshots().find((candidate) => candidate.id === request.data.snapshotId);
    if (!snapshot) return json({ error: 'Unknown forecast snapshot.' }, 404);
    if (previewInProgress) return json({ error: 'Another transfer preview is in progress.' }, 409);

    const swapRequest = { ...request.data, snapshot, recipient: deps.forecasts.previewRecipient };
    const input = swapPreviewInput(swapRequest);
    previewInProgress = true;
    try {
      const timeline = await deps.replayTransfers(transferPreviewSchema.parse(input.preview));
      return json(swapPreviewResult(swapRequest, input, timeline));
    } catch (error) {
      const phase = error instanceof TransferReplayError ? error.phase : 'unexpected';
      deps.logger?.warn({ phase }, 'forecast preview failed');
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

  app.get('/runs/:id/evidence', (c) => {
    const runId = c.req.param('id');
    const scoped = deps.bus.history({ runId });
    if (!scoped.length && !deps.runs?.get(runId)) {
      return json({ error: 'Run not found' }, 404);
    }
    return json(collectDemoEvidence(scoped, runId));
  });

  app.get('/mandate', async (c) => {
    const target = c.req.query('target') ?? deps.status.treasuryTransfer?.token;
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
    const view = await deps.mandate.getMandate({
      target: getAddress(target.toLowerCase()),
      principal: getAddress(principal.toLowerCase()),
      agent: getAddress(agent.toLowerCase()),
    });
    return json(await enrichMandateView(view, deps));
  });

  app.get('/mandates', async () => {
    const { agent, principal } = deps.status;
    if (!deps.mandate) {
      return json({ error: 'No RAMS registry is configured for this chain.' }, 503);
    }
    if (!agent || !principal) {
      return json({ error: 'The agent and principal addresses are not configured.' }, 400);
    }
    const mandate = deps.mandate;
    const targets = [
      ...new Map((deps.mandateTargets?.() ?? []).map((entry) => [entry.target.toLowerCase(), entry])).values(),
    ];
    const views = await Promise.all(
      targets.map(async ({ target, label }) => ({
        label,
        view: await mandate.getMandate({ agent, principal, target }),
      })),
    );
    const mandates = await Promise.all(
      views
        .filter(({ view }) => view.exists)
        .map(async ({ label, view }) => ({ label, ...(await enrichMandateView(view, deps)) })),
    );
    return json({ mandates });
  });

  app.onError((error, c) => {
    deps.logger?.error({ err: error, method: c.req.method, path: c.req.path }, 'unhandled request error');
    return json({ error: 'Internal server error.' }, 500);
  });

  return app;
}
