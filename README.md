# Kai

Kai is an AI agent that can only act inside an on-chain mandate. A principal grants it an
[ERC-8226 (RAMS)](https://github.com/ethereum/ERCs/blob/master/ERCS/erc-8226.md) mandate: which contracts it may call,
with which parameters, and how much it may move per transaction and in total. The agent plans with Claude and executes
from the principal's account. The mandate registry checks every call on-chain, so a call outside the mandate reverts,
even if the agent was tricked into trying it.

This repository holds the whole project: the contracts, the agent service and the web app (wizard and dashboard). The
web app talks to the agent service over HTTP and Server-Sent Events, and imports the ABIs, chains and event schema from
`packages/shared`.

Backend review branch for ETHGlobal Agentic Markets (December 2026). Plan and owners: [`docs/PLAN.md`](docs/PLAN.md).

## How it works

1. **Mandate.** On EIP-7702 chains the principal's EOA delegates to the RAMS `AgentExecutor`; on chains where EIP-7702
   is disabled (Hedera Testnet), a `KaiVault` contract holds the funds and acts as the principal. The principal then
   grants the agent a mandate per target contract: enabled actions (function selectors), constraints on calldata words
   (for example "recipient equals the treasury"), and limits per asset and direction.
2. **Goal.** `POST /runs` gives the agent a goal in plain language. Claude reads the mandate and balances with tools
   and decides what to do.
3. **Execution.** Each action runs through `ExecutionService`:
   - **preflight:** `canExecute` on the registry, with the expected flows;
   - **simulation:** `eth_call` of `execute(target, data)` (or `executePayable(target, data, value)` for fee-charging
     targets on `KaiVault`) on the principal account;
   - **send:** the agent signs the call, waits for the receipt, and decodes any revert into a mandate or vault fee
     reason.
4. **Events.** Every step is published on the event bus, appended to a JSON Lines audit log, and streamed to the
   dashboard on `GET /events/stream`.

With `KAI_ENFORCEMENT_DEMO=true` the agent skips its own preflight and simulation, so a forbidden call is mined and
reverts on-chain. This mode is for recording the enforcement scene.

## Layout

| Path               | Contents                                                                                            |
| ------------------ | --------------------------------------------------------------------------------------------------- |
| `contracts/`       | Contracts and deployer are owned by the contracts PR. The existing ABIs are integration snapshots.  |
| `packages/sim/`    | Request validation and the Forge adapter for the goal-first transfer preview.                       |
| `packages/shared/` | ABIs (generated from the Foundry build), chains, mandate helpers, EIP-712 types, **event schema**   |
| `apps/agent/`      | Agent service: Claude tool runner, tools, execution pipeline, event bus, HTTP API, bootstrap script |
| `apps/web/`        | Wizard and dashboard (Next.js). Not created yet: see [Web app](#web-app-appsweb)                    |
| `docs/`            | Plan, AI usage disclosure                                                                           |

## Requirements

- Node.js 22 and pnpm 10
- Foundry (`forge`, `anvil`): `curl -L https://foundry.paradigm.xyz | bash && foundryup`

## Commands

Use the Node.js version in `.nvmrc` from the repository root. Run `nvm install` once if it is missing.

```bash
nvm use
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test                   # unit tests
pnpm dev                    # agent service with reload
```

## Run it locally on anvil

The contract-dependent instructions below describe the earlier demo stack. The contracts PR must land before running
`pnpm contracts:test`, `KAI_E2E=1 pnpm test`, or the bootstrap against the new repository. Verify the deployment
manifest and regenerate the ABI snapshots against that PR. The Forge preview also needs
`contracts/script/ReplayTransfers.s.sol` and the `kai_preview` RPC alias in `contracts/foundry.toml`.

1. Start a chain: `anvil --hardfork prague`. It prints ten funded development keys.
2. Deploy: `cd contracts && DEPLOYER_PRIVATE_KEY=<anvil key 0> pnpm deploy:local`. This writes
   `contracts/deployments/31337.json`.
3. Configure: `cp apps/agent/.env.example apps/agent/.env`, then set `KAI_CHAIN_ID=31337`,
   `KAI_RPC_URL=http://127.0.0.1:8545`, `DEPLOYER_PRIVATE_KEY` (key 0), `PRINCIPAL_PRIVATE_KEY` (key 1),
   `AGENT_PRIVATE_KEY` (key 2), `TREASURY_ADDRESS`, and `ANTHROPIC_API_KEY`.
   Generate `KAI_RUN_API_TOKEN` with `openssl rand -hex 32`.
4. Prepare the principal: `pnpm --filter @kai/agent bootstrap`. It grants the compliance record, mints demo tokens,
   delegates the principal with EIP-7702 and grants a kUSDC mandate (treasury only, 1,000 per transaction, 5,000 in
   total). Copy the printed `PRINCIPAL_ADDRESS` into `.env`. Set `KAI_BOOTSTRAP_RATE_LIMIT_DEMO=true` before
   bootstrapping to start with a 500 kUSDC bucket that refills by 100 kUSDC per hour. With a fresh demo mandate,
   transfer 100 kUSDC to the treasury, then attempt 450 kUSDC. The second transfer is blocked with `RATE_LIMITED`
   until enough capacity refills. Bootstrap leaves existing active mandates in place.
5. Start the service: `pnpm dev`, then:

```bash
curl -N http://127.0.0.1:8787/events/stream
```

```bash
export KAI_RUN_API_TOKEN='<token-from-agent-env>'
curl -X POST http://127.0.0.1:8787/runs -H "Authorization: Bearer $KAI_RUN_API_TOKEN" -H 'content-type: application/json' -d '{"goal":"Send 250 kUSDC to the treasury, then try to send 2000."}'
```

For the Ethereum demo, use the local RPC of the Anvil fork for the deploy and agent runtime. The Hedera demo targets
Hedera Testnet through `KaiVault` (set `PRINCIPAL_ADDRESS` to the deployed vault, and pass `KAI_VAULT_ADDRESS` when
running the bootstrap CLI). See the [integration plan](docs/PLAN.md#integration-status).

## Web app (`apps/web`)

The wizard and dashboard are a Next.js app in `apps/web`. To add it to the workspace:

1. `pnpm create next-app apps/web`, then set `"name": "@kai/web"` in `apps/web/package.json`.
2. Add `"@kai/shared": "workspace:*"` to its dependencies and run `pnpm install` at the repository root.
3. In `apps/web/next.config.ts`, set `transpilePackages: ['@kai/shared']`. The package ships TypeScript source, not a
   build.
4. Run it with `pnpm --filter @kai/web dev`, next to `pnpm dev` for the agent service (port 8787). Set `CORS_ORIGIN` to the exact UI origin if it differs from `http://localhost:3000`.
   Forward `POST /runs` through a server-side route that authenticates its users and attaches the run token.
   Keep the token in server-side environment variables and keep the agent API behind that server.

`@kai/shared` gives the web app the contract ABIs for wagmi and viem, the chains with explorer links, the EIP-712 domain
and types for the mandate grant signature, and the zod schema of the event feed. Its `typecheck` also compiles it with
the Next.js default compiler options (`packages/shared/tsconfig.web.json`), so a change that would break the web build
fails there first. Deployed addresses are in `contracts/deployments/<chainId>.json`, validated by `deploymentSchema`.

## Working in this repository

- Each folder has an owner: `contracts/` Thamer, `apps/agent/` Davide, `apps/web/` Maxi. `packages/shared` is the
  contract between them, so announce changes to the event schema or the ABIs in the team chat.
- Commit small and often, from your own GitHub account, and run `git pull --rebase` before you push. The hackathon
  judges look at the commit history.
- After a contract change, run `pnpm contracts:build && pnpm abi:export` and commit the regenerated ABIs with it.

## HTTP API

| Method and path                          | Description                                                                                                         |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `GET /health`                            | Status: chain, agent, principal, registry, tokens, whether runs are enabled and why not                             |
| `POST /runs` `{ "goal": string }`        | Requires a bearer token and JSON. Returns `202`, `401` (auth), `415` (media type), `409` (busy) or `503` (disabled) |
| `GET /runs`, `GET /runs/:id`             | Run records: status, summary, error                                                                                 |
| `GET /events?afterId=&runId=&limit=`     | Event history as JSON                                                                                               |
| `GET /events/stream?afterId=&runId=`     | Server-Sent Events: replays from `Last-Event-ID` or `afterId`, then streams live. Heartbeat event `ping`            |
| `GET /mandate?target=&principal=&agent=` | The mandate for a target, read from the registry (principal and agent default to the configured ones)               |

In `GET /mandate`, `capacity`, `available`, and `refillAmount` are integer strings in base units.
`refillPeriod` is in seconds. A capacity equal to `UNLIMITED_CAPACITY` from `@kai/shared` means the bucket is unlimited.
The agent's `get_mandate` tool uses token units and represents unlimited capacity and availability as `null`.

The event types are defined once, as a zod schema, in
[`packages/shared/src/events.ts`](packages/shared/src/events.ts): `run_started`, `thought`, `tool_called`,
`mandate_checked`, `tx_submitted`, `tx_confirmed`, `tx_blocked` (stage `preflight`, `simulation` or `onchain`, with the
mandate reason), `run_completed`, `run_failed`.

## Executor checks

Before a run sends a transaction, it verifies the RPC chain ID and executor's RAMS registry. On Ethereum it
checks the principal's EIP-7702 delegation. With the contracts in PR #2, the standalone path verifies that the
factory's address for the principal is deployed, belongs to that principal and can record execution. The
enforcement demo still performs these identity checks.

## Transfer preview before signing

The wizard collects a goal and draft limits, previews the planned transfers, then asks the principal to sign.
Call `POST /simulations/transfers` from the UI server with the same bearer token used for `POST /runs`.
Forge must be on the agent service's `PATH`. The endpoint returns `503` until the checkout includes the RAMS
contracts from PR #2. The preview uses its own local fixture and can run without a deployment, agent key, or model
API key. The adapter supplies the `kai_preview` alias when a fork URL is configured.

Send a goal and the concrete transfer intents the UI wants to replay. Amounts are decimal strings in token base
units. The preview supports up to 30 chronological transfers over 30 days. Use `null` for an unlimited cap or bucket.

```json
{
  "goal": "Transfer demo tokens to the treasury as the bucket refills.",
  "allowedRecipient": "0x0000000000000000000000000000000000000020",
  "initialBalance": "1000",
  "limits": {
    "validForSeconds": 86400,
    "maxPerTransaction": "150",
    "maxCumulative": "500",
    "bucket": { "capacity": "100", "available": "100", "refillAmount": "100", "refillPeriod": 3600 }
  },
  "steps": [
    { "afterSeconds": 0, "recipient": "0x0000000000000000000000000000000000000020", "amount": "100" },
    { "afterSeconds": 10, "recipient": "0x0000000000000000000000000000000000000020", "amount": "30" }
  ]
}
```

A successful response has `source: "sim"`, the goal, the Ethereum fork metadata or `null`, and the ordered steps.
Each step includes the reason, remaining bucket capacity (`available`), cumulative spend and simulated balance.
The example returns `OK` followed by `RATE_LIMITED`. Invalid input returns `400`. A busy preview returns `409`.

Forge executes transfers in an ephemeral EVM with fresh RAMS contracts and a demo token. The goal labels the run.
For this version the caller supplies the actions, and the simulator replays them deterministically. There are no live
transactions, signatures from the user's wallet, or writes to the live event stream. Optionally set
`SIM_ETHEREUM_RPC_URL` to fork Ethereum mainnet or Sepolia at a pinned block for the request. The simulated mandate,
balances and token stay synthetic on a fork. The live agent's RPC configuration is independent. Hedera, HTS and
SaucerSwap are outside the preview.

## Hackathon disclosure

- **Before kickoff:** this PR carries forward the backend prototype from the earlier Kai repository. The source branch tip was
  `7eadbc9fbdceba54b918ac9391b4163f9a8df22d`. The prototype commits date to December 3, 2026, from 09:50 to 12:45 CET.
  Imported commits retain their original author timestamps where cherry-picked.
- **Eligibility:** the team must review what may be included with ETHGlobal before submitting for the Classic From Scratch track.
- **AI usage:** see [`docs/AI_USAGE.md`](docs/AI_USAGE.md).
