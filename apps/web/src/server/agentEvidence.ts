import 'server-only';

import { evidenceSchema, type RunEvidence } from '@/audit/evidence';
import { runIdSchema } from '@/runs/contracts';
import { type AgentRead, parseAgentJson, requestAgent } from './agentTransport';

export async function readAgentEvidence(runId: string, signal?: AbortSignal): Promise<AgentRead<RunEvidence>> {
  if (!runIdSchema.safeParse(runId).success) return { ok: false, status: 400, message: 'Invalid run ID.' };

  const response = await requestAgent(`/runs/${runId}/evidence`, { signal });
  if (!response.ok) return response;
  if (response.data.status === 404) {
    return { ok: false, status: 404, message: 'Run evidence is unavailable from this deployment.' };
  }
  if (!response.data.ok) {
    return { ok: false, status: 502, message: 'The agent service could not load run evidence.' };
  }

  const result = await parseAgentJson(response.data, evidenceSchema);
  if (result.ok && result.data.runId !== runId) {
    return { ok: false, status: 502, message: 'The agent returned evidence for a different run.' };
  }
  return result;
}
