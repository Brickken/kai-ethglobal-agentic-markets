import { previewForecast } from '@/server/agentForecasts';
import { operatorRoute } from '@/server/operatorRoute';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

export function POST(request: Request) {
  return operatorRoute(request, () => previewForecast(request));
}
