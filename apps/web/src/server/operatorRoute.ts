import 'server-only';

import { type OperatorAccess, getOperatorAccess } from './operator';
import type { AgentRead } from './agentReads';

const accessErrors = {
  'signed-out': { status: 401, message: 'Sign in with GitHub to continue.' },
  forbidden: { status: 403, message: 'This GitHub account is not an authorized operator.' },
  unavailable: { status: 503, message: 'Dashboard sign-in is unavailable.' },
} satisfies Record<Exclude<OperatorAccess['status'], 'authorized'>, { status: number; message: string }>;

export function dashboardJson(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

export async function withOperator<T>(request: Request, read: () => Promise<AgentRead<T>>) {
  const access = await getOperatorAccess(request.headers);
  if (access.status !== 'authorized') {
    const error = accessErrors[access.status];
    return dashboardJson({ error: error.message }, error.status);
  }

  const result = await read();
  return result.ok ? dashboardJson(result.data) : dashboardJson({ error: result.message }, result.status);
}
