import { readAgentHealth } from '../../../../server/agentReads';
import { withOperator } from '../../../../server/operatorRoute';

export function GET(request: Request) {
  return withOperator(request, readAgentHealth);
}
