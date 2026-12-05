import { readAgentForecasts } from '@/server/agentForecasts';
import { withOperator } from '@/server/operatorRoute';

export const dynamic = 'force-dynamic';

export function GET(request: Request) {
  return withOperator(request, readAgentForecasts);
}
