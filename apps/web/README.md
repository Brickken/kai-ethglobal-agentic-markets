# Kai dashboard

From the monorepo root, install the workspace and start the dashboard.

```bash
pnpm install --frozen-lockfile
pnpm --filter @kai/web dev
```

Open `http://localhost:3000`. To verify the dashboard, run `pnpm --filter @kai/web lint`,
`pnpm --filter @kai/web typecheck`, and `pnpm --filter @kai/web build`.

## Operator access and agent connection

Copy `apps/web/.env.example` to `apps/web/.env.local`. Register a GitHub OAuth app with a callback at
`<dashboard-origin>/api/auth/callback/github` and set `BETTER_AUTH_URL` to that dashboard origin. Generate an independent
`BETTER_AUTH_SECRET` with `openssl rand -hex 32`. Set `KAI_OPERATOR_GITHUB_IDS` to a comma-separated list of GitHub
numeric user IDs. An operator can read their own ID with `gh api user --jq '.id'`.

Set `KAI_AGENT_BASE_URL` to the private origin of the Hono agent and `KAI_RUN_API_TOKEN` to the value configured by
that agent. Both values are read on the Next.js server. The first two authenticated reads are `GET /api/kai/health`
and `GET /api/kai/mandate`. On the Treasury Transfer backend, the mandate target defaults to the configured demo token.
To read a specific contract, pass its EVM address as `?target=`.

Anvil runs alongside the agent. Prepare the deployment and mandate using the root README, then sign in to confirm that
the dashboard reports Anvil (`31337`) and the expected mandate. Run submission and the live event stream are a separate
integration step.
