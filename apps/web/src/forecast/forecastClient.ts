import { z } from 'zod';
import { forecastPreviewSchema, type ForecastLens, type SizingPolicy } from './contracts';

const errorBody = z.object({ error: z.string().max(512) });

export async function requestForecastPreview(
  request: { snapshotId: string; lens: ForecastLens; sizing: SizingPolicy },
  signal?: AbortSignal,
) {
  const response = await fetch('/api/kai/forecasts/preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
    signal,
  });
  const body: unknown = await response.json().catch(() => undefined);
  if (response.ok) {
    const preview = forecastPreviewSchema.safeParse(body);
    if (preview.success) return preview.data;
    throw new Error('The preview came back in an unexpected shape.');
  }
  if ([401, 403].includes(response.status)) throw new Error('Operator access expired. Sign in again to continue.');
  const error = errorBody.safeParse(body);
  throw new Error(error.success ? error.data.error : 'The preview is currently unavailable.');
}
