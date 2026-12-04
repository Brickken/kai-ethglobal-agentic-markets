import 'server-only';

import { type OperatorAccess, getOperatorAccess } from './operator';
import type { AgentRead } from './agentTransport';

const accessErrors = {
  'signed-out': { status: 401, message: 'Sign in with GitHub to continue.' },
  forbidden: { status: 403, message: 'This GitHub account is not an authorized operator.' },
  unavailable: { status: 503, message: 'Dashboard sign-in is unavailable.' },
} satisfies Record<Exclude<OperatorAccess['status'], 'authorized'>, { status: number; message: string }>;

export function dashboardJson(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

export async function operatorRoute(request: Request, handle: () => Response | Promise<Response>) {
  const access = await getOperatorAccess(request.headers);
  if (access.status !== 'authorized') {
    const error = accessErrors[access.status];
    return dashboardJson({ error: error.message }, error.status);
  }

  return handle();
}

export function agentJson<T>(result: AgentRead<T>, status = 200) {
  return result.ok ? dashboardJson(result.data, status) : dashboardJson({ error: result.message }, result.status);
}

export function withOperator<T>(request: Request, read: () => Promise<AgentRead<T>>) {
  return operatorRoute(request, async () => agentJson(await read()));
}
