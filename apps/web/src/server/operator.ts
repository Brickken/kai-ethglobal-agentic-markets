import 'server-only';

import { betterAuth } from 'better-auth';
import { getAccountCookie } from 'better-auth/cookies';
import { customSession } from 'better-auth/plugins';
import { z } from 'zod';

const config = z
  .object({
    BETTER_AUTH_URL: z.url({ protocol: /^https?$/ }),
    BETTER_AUTH_SECRET: z.string().min(32),
    GITHUB_CLIENT_ID: z.string().min(1),
    GITHUB_CLIENT_SECRET: z.string().min(1),
  })
  .safeParse(process.env);

export function isOperatorOrigin(request: Request) {
  return config.success && request.headers.get('Origin') === new URL(config.data.BETTER_AUTH_URL).origin;
}

export function parseOperatorIds(raw: string | undefined) {
  return new Set(
    (raw ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter((id) => /^\d+$/.test(id)),
  );
}

const allowedAccounts = parseOperatorIds(process.env.KAI_OPERATOR_GITHUB_IDS);

export const auth =
  config.success && allowedAccounts.size > 0
    ? betterAuth({
        baseURL: config.data.BETTER_AUTH_URL,
        secret: config.data.BETTER_AUTH_SECRET,
        session: { expiresIn: 4 * 60 * 60 },
        socialProviders: {
          github: {
            clientId: config.data.GITHUB_CLIENT_ID,
            clientSecret: config.data.GITHUB_CLIENT_SECRET,
          },
        },
        plugins: [
          customSession(async ({ user, session }, context) => {
            const account = await getAccountCookie(context);
            const isOperator =
              account?.providerId === 'github' && account.userId === user.id && allowedAccounts.has(account.accountId);
            return { user, session, isOperator };
          }),
        ],
      })
    : null;

export type OperatorAccess =
  { status: 'authorized'; name: string } | { status: 'signed-out' | 'forbidden' | 'unavailable' };

export async function getOperatorAccess(headers: Headers): Promise<OperatorAccess> {
  if (!auth) return { status: 'unavailable' };

  try {
    const session = await auth.api.getSession({ headers });
    if (!session) return { status: 'signed-out' };

    if (!session.isOperator) return { status: 'forbidden' };

    return { status: 'authorized', name: session.user.name };
  } catch {
    return { status: 'unavailable' };
  }
}
