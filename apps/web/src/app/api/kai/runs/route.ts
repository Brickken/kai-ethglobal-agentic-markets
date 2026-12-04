import { createRun, readRuns } from '@/server/agentRuns';
import { operatorRoute } from '@/server/operatorRoute';

export const dynamic = 'force-dynamic';

export function GET(request: Request) {
  return operatorRoute(request, () => readRuns(request));
}

export function POST(request: Request) {
  return operatorRoute(request, () => createRun(request));
}
