import { readAgentEvidence } from '@/server/agentEvidence';
import { withOperator } from '@/server/operatorRoute';

export const runtime = 'nodejs';

export function GET(request: Request, { params }: { params: Promise<{ runId: string }> }) {
  return withOperator(request, async () => {
    const { runId } = await params;
    return readAgentEvidence(runId, request.signal);
  });
}
