import 'server-only';

import type { z } from 'zod';
import {
  busyRunSchema,
  eventCursorSchema,
  eventHistorySchema,
  pendingRunSchema,
  runIdSchema,
  runListSchema,
  runRequestSchema,
  runSchema,
} from '@/runs/contracts';
import { parseAgentJson, requestAgent } from './agentTransport';
import { isOperatorOrigin } from './operator';
import { agentJson, dashboardJson } from './operatorRoute';

const MAX_RUN_BODY_BYTES = 28_000;

async function readJsonBody(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return { status: 400 } as const;

  const decoder = new TextDecoder('utf-8', { fatal: true });
  let body = '';
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RUN_BODY_BYTES) return { status: 413 } as const;
      body += decoder.decode(value, { stream: true });
    }
    const value: unknown = JSON.parse(body + decoder.decode());
    return { status: 200, value } as const;
  } catch {
    return { status: 400 } as const;
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function createRun(request: Request) {
  if (!isOperatorOrigin(request)) return dashboardJson({ error: 'Run requests require the dashboard origin.' }, 403);
  const mediaType = request.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase();
  if (mediaType !== 'application/json') return dashboardJson({ error: 'Send the goal as JSON.' }, 415);

  const body = await readJsonBody(request);
  if (body.status === 413) return dashboardJson({ error: 'Run request is too large.' }, 413);
  const parsed = runRequestSchema.safeParse(body.status === 200 ? body.value : undefined);
  if (!parsed.success) return dashboardJson({ error: 'Enter a goal of 1 to 4,000 characters.' }, 400);

  const result = await requestAgent('/runs', { body: JSON.stringify(parsed.data), signal: request.signal });
  if (!result.ok) return agentJson(result);
  const response = result.data;
  if (response.status === 202) return agentJson(await parseAgentJson(response, runSchema), 202);
  if (response.status === 409) {
    const conflict: unknown = await response.json().catch(() => undefined);
    const pending = pendingRunSchema.safeParse(conflict);
    if (pending.success) {
      return dashboardJson({ ...pending.data, error: 'A transaction is still pending. Wait for its receipt.' }, 409);
    }
    const busy = busyRunSchema.safeParse(conflict);
    return dashboardJson(
      {
        code: 'RUN_BUSY',
        activeRunId: busy.success ? busy.data.activeRunId : undefined,
        error: 'The agent already has a run starting or in progress.',
      },
      409,
    );
  }
  if (response.status === 503) return dashboardJson({ error: 'The agent has disabled run submission.' }, 503);
  return dashboardJson({ error: 'The agent could not confirm run submission.' }, 502);
}

async function readRunJson<T>(
  request: Request,
  path: '/runs' | `/runs/${string}` | '/events',
  schema: z.ZodType<T>,
  query?: URLSearchParams,
) {
  const result = await requestAgent(path, { query, signal: request.signal });
  if (!result.ok) return agentJson(result);
  if (result.data.status === 404) return dashboardJson({ error: 'Run not found.' }, 404);
  if (!result.data.ok) return dashboardJson({ error: 'The agent could not complete this read.' }, 502);
  return agentJson(await parseAgentJson(result.data, schema));
}

export const readRuns = (request: Request) => readRunJson(request, '/runs', runListSchema);

export function readRun(request: Request, runId: string) {
  if (!runIdSchema.safeParse(runId).success) return dashboardJson({ error: 'Invalid run ID.' }, 400);
  return readRunJson(request, `/runs/${runId}`, runSchema);
}

function eventQuery(request: Request, streaming: boolean) {
  const query = new URL(request.url).searchParams;
  const allowed = new URLSearchParams();
  for (const [key, value] of query) {
    const parser = key === 'runId' ? runIdSchema : eventCursorSchema;
    if (allowed.has(key) || !parser.safeParse(value).success) return null;
    if (key === 'runId' || key === 'afterId') {
      allowed.set(key, value);
      continue;
    }
    const acceptsLimit = !streaming && key === 'limit';
    if (!acceptsLimit || Number(value) <= 0) return null;
    allowed.set(key, value);
  }
  return allowed;
}

export function readEvents(request: Request) {
  const query = eventQuery(request, false);
  if (!query) return dashboardJson({ error: 'Invalid event history query.' }, 400);
  return readRunJson(request, '/events', eventHistorySchema, query);
}

export async function streamEvents(request: Request) {
  const query = eventQuery(request, true);
  const lastEventId = request.headers.get('Last-Event-ID') ?? undefined;
  if (!query || !eventCursorSchema.optional().safeParse(lastEventId).success) {
    return dashboardJson({ error: 'Invalid event stream cursor.' }, 400);
  }

  const result = await requestAgent('/events/stream', { query, lastEventId, signal: request.signal });
  if (!result.ok) return agentJson(result);
  const response = result.data;
  const isEventStream = response.ok && response.headers.get('Content-Type')?.startsWith('text/event-stream');
  if (!isEventStream || !response.body) {
    return dashboardJson({ error: 'The agent event stream is unavailable.' }, 502);
  }
  return new Response(response.body, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'private, no-store, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
}
