import 'server-only';

import { z } from 'zod';

export type AgentRead<T> = { ok: true; data: T } | { ok: false; status: number; message: string };

type AgentPath =
  | '/health'
  | '/mandate'
  | '/mandates'
  | '/runs'
  | `/runs/${string}`
  | '/events'
  | '/events/stream'
  | '/forecasts'
  | '/forecasts/preview';

interface AgentRequest {
  query?: URLSearchParams;
  signal?: AbortSignal;
  lastEventId?: string;
  body?: string;
  /** Overrides the default 8 s timeout, e.g. for a simulator replay. */
  timeoutMs?: number;
}

const config = z
  .object({
    KAI_AGENT_BASE_URL: z.url({ protocol: /^https?$/ }),
    KAI_RUN_API_TOKEN: z.string().min(1),
  })
  .safeParse(process.env);

export async function requestAgent(path: AgentPath, options: AgentRequest = {}): Promise<AgentRead<Response>> {
  if (!config.success) {
    return { ok: false, status: 503, message: 'Configure the dashboard connection to the agent service.' };
  }

  const url = new URL(path, config.data.KAI_AGENT_BASE_URL);
  if (options.query) url.search = options.query.toString();
  const streaming = path === '/events/stream';
  const headers = new Headers({
    Authorization: `Bearer ${config.data.KAI_RUN_API_TOKEN}`,
    Accept: streaming ? 'text/event-stream' : 'application/json',
  });
  if (options.body !== undefined) headers.set('Content-Type', 'application/json');
  if (streaming && options.lastEventId !== undefined) headers.set('Last-Event-ID', options.lastEventId);
  // Reopen streams periodically so long-lived connections revalidate the operator session.
  const timeout = AbortSignal.timeout(options.timeoutMs ?? (streaming ? 120_000 : 8_000));
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;

  try {
    const response = await fetch(url, {
      method: options.body === undefined ? 'GET' : 'POST',
      body: options.body,
      signal,
      headers,
      cache: 'no-store',
      redirect: 'error',
    });
    return { ok: true, data: response };
  } catch {
    return { ok: false, status: 502, message: 'The agent service is currently unreachable.' };
  }
}

export async function parseAgentJson<T>(response: Response, schema: z.ZodType<T>): Promise<AgentRead<T>> {
  const body: unknown = await response.json().catch(() => undefined);
  const parsed = schema.safeParse(body);
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, status: 502, message: 'The agent returned an unexpected response.' };
}
