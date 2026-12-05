import 'server-only';

import {
  type ForecastList,
  forecastListSchema,
  forecastPreviewRequestSchema,
  forecastPreviewSchema,
} from '@/forecast/contracts';
import { type AgentRead, parseAgentJson, requestAgent } from './agentTransport';
import { isOperatorOrigin } from './operator';
import { agentJson, dashboardJson } from './operatorRoute';

/** A forge replay of up to 30 swaps on the fork takes longer than an ordinary read. */
const PREVIEW_TIMEOUT_MS = 90_000;
const MAX_PREVIEW_BODY_BYTES = 1024;

export async function readAgentForecasts(): Promise<AgentRead<ForecastList>> {
  const result = await requestAgent('/forecasts');
  if (!result.ok) return result;
  if (result.data.status === 503) return { ok: false, status: 503, message: 'The agent has no forecast snapshots.' };
  if (!result.data.ok) return { ok: false, status: 502, message: 'The agent could not read its forecasts.' };
  return parseAgentJson(result.data, forecastListSchema);
}

export async function previewForecast(request: Request) {
  if (!isOperatorOrigin(request)) return dashboardJson({ error: 'Previews require the dashboard origin.' }, 403);
  const mediaType = request.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase();
  if (mediaType !== 'application/json') return dashboardJson({ error: 'Send the preview request as JSON.' }, 415);
  const text = await request.text().catch(() => '');
  if (text.length > MAX_PREVIEW_BODY_BYTES) return dashboardJson({ error: 'Preview request is too large.' }, 413);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  const parsed = forecastPreviewRequestSchema.safeParse(body);
  if (!parsed.success) return dashboardJson({ error: 'Choose a forecast, a lens and a sizing policy.' }, 400);

  const result = await requestAgent('/forecasts/preview', {
    body: JSON.stringify(parsed.data),
    signal: request.signal,
    timeoutMs: PREVIEW_TIMEOUT_MS,
  });
  if (!result.ok) return agentJson(result);
  const response = result.data;
  if (response.ok) return agentJson(await parseAgentJson(response, forecastPreviewSchema));
  if (response.status === 404) return dashboardJson({ error: 'The agent does not know this forecast.' }, 404);
  if (response.status === 409) return dashboardJson({ error: 'Another preview is running. Try again shortly.' }, 409);
  if (response.status === 503) return dashboardJson({ error: 'The RAMS simulator is unavailable.' }, 503);
  return dashboardJson({ error: 'The agent could not complete the preview.' }, 502);
}
