import { readRun } from '@/server/agentRuns';
import { operatorRoute } from '@/server/operatorRoute';

export const dynamic = 'force-dynamic';

export function GET(request: Request, context: RouteContext<'/api/kai/runs/[runId]'>) {
  return operatorRoute(request, async () => {
    const { runId } = await context.params;
    return readRun(request, runId);
  });
}
