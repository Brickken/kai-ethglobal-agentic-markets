import { toNextJsHandler } from 'better-auth/next-js';
import { auth } from '../../../../server/operator';
import { dashboardJson } from '../../../../server/operatorRoute';

const handler = auth ? toNextJsHandler(auth) : null;
const getPaths = new Set(['/api/auth/callback/github', '/api/auth/get-session']);
const postPaths = new Set(['/api/auth/sign-in/social', '/api/auth/sign-out']);

export function GET(request: Request) {
  if (!getPaths.has(new URL(request.url).pathname)) return dashboardJson({ error: 'Not found.' }, 404);
  return handler?.GET(request) ?? dashboardJson({ error: 'Dashboard sign-in is unavailable.' }, 503);
}

export function POST(request: Request) {
  if (!postPaths.has(new URL(request.url).pathname)) return dashboardJson({ error: 'Not found.' }, 404);
  return handler?.POST(request) ?? dashboardJson({ error: 'Dashboard sign-in is unavailable.' }, 503);
}
