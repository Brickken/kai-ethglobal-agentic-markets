import { streamEvents } from '@/server/agentRuns';
import { operatorRoute } from '@/server/operatorRoute';

export const dynamic = 'force-dynamic';

export function GET(request: Request) {
  return operatorRoute(request, () => streamEvents(request));
}
