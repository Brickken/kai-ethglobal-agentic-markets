# Kai dashboard

From the monorepo root, install the workspace and start the dashboard.

```bash
pnpm install --frozen-lockfile
pnpm --filter @kai/web dev
```

Open `http://localhost:3000`. To verify the dashboard, run `pnpm --filter @kai/web lint`,
`pnpm --filter @kai/web typecheck`, and `pnpm --filter @kai/web build`.

## What each window does

| Window                      | What to use it for                                                                                                                                                                                        |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Terminal**                | Type `help`, `status`, `mandate` or `clear` in the CRT. Scroll inside the window for the goal editor and **Run once**. Use **Treasury Transfer** to prepare a goal for the configured token and treasury. |
| **Overview**                | Check the chain, active deployment-wide skill, agent, principal and executor addresses.                                                                                                                   |
| **RAMS · Mandate**          | Review the configured mandate, expiry, balances, per-transaction cap and remaining allowance. Open **Build a mandate** to inspect another contract and grant a scoped ERC-20 transfer permission.         |
| **Forecast**                | Inspect Chainlink history and the forecast band, then use Forge to replay the scenario's proposed USDC outflows under separate simulated RAMS caps.                                                       |
| **Autonomous trigger**      | View schedule metadata when the agent reports it. The current agent starts its interval from environment configuration. Scheduled runs appear in history.                                                 |
| **History & live timeline** | Choose a run and follow checks, transaction hashes, receipts and failure reasons. A run link preserves the selected run across reloads.                                                                   |
| **HCS audit trail**         | Review audit messages for the selected run, including topic, sequence and explorer links. When the evidence API is available, Kai checks its report against the run’s receipts and HCS events.            |

Drag a desktop window by its title bar, or focus the bar and use the arrow keys. Use the caret, Enter or a
double-click on the title bar to fold it. The dock reopens closed windows and restores the default layout.
The layout is saved in the current browser. On narrow screens the windows stack in a scrollable column.
Switch to **Dojo** to see the cobra backdrop. Kai skips the backdrop animation when the system requests reduced motion.

## Operator access and agent connection

Copy `apps/web/.env.example` to `apps/web/.env.local`. Register a GitHub OAuth app with a callback at
`<dashboard-origin>/api/auth/callback/github` and set `BETTER_AUTH_URL` to that dashboard origin. Generate an independent
`BETTER_AUTH_SECRET` with `openssl rand -hex 32`. Set `KAI_OPERATOR_GITHUB_IDS` to a comma-separated list of GitHub
numeric user IDs. An operator can read their own ID with `gh api user --jq '.id'`.

Set `KAI_AGENT_BASE_URL` to the private origin of the Hono agent and `KAI_RUN_API_TOKEN` to the value configured by
that agent. Both values are read on the Next.js server. The first two authenticated reads are `GET /api/kai/health`
and `GET /api/kai/mandate`. On the Treasury Transfer backend, the mandate target defaults to the configured demo token.
To read a specific contract, pass its EVM address as `?target=`.

Deploy Next.js within the same trust boundary as the private agent API. The current agent exposes a single bearer token
that also authorizes run submission. Limit access to the Next.js server environment accordingly. Better Auth encrypts
and authenticates the GitHub account cookie using keys derived from `BETTER_AUTH_SECRET`.

Set `KAI_CHAIN_RPC_URL` to the same chain RPC used by the agent to evaluate mandate expiry. For a default local Anvil
instance, use `http://127.0.0.1:8545`. The dashboard verifies the chain ID and compares the deadline with the latest
block timestamp. When that timestamp is unavailable, the dashboard shows the expiry as unverified.

Anvil runs alongside the agent. Prepare the deployment and mandate using the root README, then sign in to confirm that
the dashboard reports Anvil (`31337`) and the expected mandate.

## Run once and timeline rehearsal

With the Treasury Transfer backend running, use **Run once** in the CRT terminal. For the standard Anvil mandate with a
1,000-token cap, **Use Anvil rehearsal goal** fills in the 100-token transfer followed by a 1,500-token attempt. Confirm
that the timeline shows the executed transfer, the `OVER_TX_CAP` decision and the treasury balance.

While a transaction is pending, refresh the dashboard. The selected run is restored from `?run=<id>`, and its transaction
hash stays visible until a receipt is observed. Reconnecting the live feed resumes from the latest event ID. The dashboard
reads history during recovery and only submits a new goal when the operator explicitly presses **Run once**.

Run the frontend regression tests with `pnpm --filter @kai/web test`.

## Forecast scenarios

The **Forecast** window reads the agent's committed snapshots through `/api/kai/forecasts`: 96 hours of Chainlink
ETH / USD history, then the model's p10–p90 band and median, with the live Uniswap pool price when the fork can read it.
Pick a model, a lens (median, bear, bull, fan, break) and tight or buffered caps, then **Replay on RAMS**: the server
posts to `/api/kai/forecasts/preview` (operator session, dashboard origin, JSON), the agent replays the lens's swaps on
the real RAMS contracts in forge, and the chart marks each swap executed (●) or blocked (×) with its reason. Hover for
values; **Swap table** lists every step. Maximize the window for the full chart. Forecasts are scenario inputs, not
advice.

## Rehearse scheduled runs on Anvil

Configure the **Node agent** with `KAI_TRIGGER_INTERVAL_MS` and `KAI_TRIGGER_GOAL`. Use the
funded Anvil rehearsal deployment and its RAMS-limited test token. Start the agent and dashboard,
sign in as an operator, and leave **History & live timeline** open through an interval. Check
that a run appears without pressing **Run once**. Start a manual run during a pending receipt to
exercise the same backend admission guard. Stop the agent at the end of the rehearsal.

The agent reports its schedule on `GET /health` as `intervalTrigger` with `status: "enabled"`,
`intervalMs` and `nextRunAt`, or `status: "disabled"`. The Schedule panel reads `/api/kai/health`
again after each `nextRunAt` passes, so the time stays current during long runs. Run records include `source: "manual"`
or `source: "interval"`. Schedule
management remains process configuration until the agent provides an authenticated API.
