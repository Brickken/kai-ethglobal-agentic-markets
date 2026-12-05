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

[Run the demo and see the evidence](docs/DEMO_GUIDE.md). The guide includes the video, slides and English voiceover.

## How it works

1. **Mandate.** The principal is always its own EOA. On EIP-7702 chains the EOA delegates to the RAMS `AgentExecutor`
   and keeps its funds. On chains where EIP-7702 is disabled (Hedera Testnet), the `StandaloneExecutorFactory` creates
   the principal's `StandaloneExecutor`, which the principal funds. The principal then grants the agent a mandate per
   target contract: enabled actions (function selectors), constraints on calldata words (for example "recipient equals
   the treasury"), and limits per asset and direction.
2. **Goal.** `POST /runs` gives the agent a goal in plain language. Claude reads the mandate and balances with tools
   and decides what to do.
3. **Execution.** Each action runs through `ExecutionService`:
   - **preflight:** `canExecute` on the registry, with the expected flows;
   - **simulation:** `eth_call` of `execute(target, data)` on the executor (the principal's EOA, or its
     `StandaloneExecutor`);
   - **send:** the agent signs the call, waits for the receipt, and decodes any revert into a mandate reason.
4. **Events.** Every step is published on the event bus, appended to a JSON Lines audit log, and streamed to the
   dashboard on `GET /events/stream`.

With `KAI_ENFORCEMENT_DEMO=true` the agent still checks mandate coverage and the execution account. It skips
registry preflight and simulation so a covered call that exceeds its allowance can be mined and revert on-chain. This mode is for recording the enforcement scene. The displayed revert reason is a best-effort
replay against the parent block.

## Layout

| Path                 | Contents                                                                                            |
| -------------------- | --------------------------------------------------------------------------------------------------- |
| `contracts/`         | ERC-8226 RAMS contracts, `StandaloneExecutor` and factory, deploy script, deployed addresses        |
| `packages/sim/`      | Request validation and the Forge adapter for the goal-first transfer preview.                       |
| `packages/forecast/` | Price forecasts: real Chainlink history, baseline and TimesFM models, lenses, committed snapshots   |
| `tools/timesfm/`     | Local TimesFM 2.5 sidecar (Python, loopback only)                                                   |
| `packages/shared/`   | ABIs (generated from the Foundry build), chains, mandate helpers, EIP-712 types, **event schema**   |
| `apps/agent/`        | Agent service: Claude tool runner, tools, execution pipeline, event bus, HTTP API, bootstrap script |
| `apps/web/`          | Next.js operator dashboard. See [Web app](#web-app-appsweb).                                        |
| `docs/`              | Plan, AI usage disclosure                                                                           |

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

Initialize the pinned Foundry dependencies with `git submodule update --init --recursive`.

Contract tests: `cd contracts && forge test`. On-chain end-to-end test: `KAI_E2E=1 pnpm --filter @kai/agent test`.
Run `pnpm contracts:build` before the demo to warm the Forge cache for the preview.

1. Start a chain: `anvil --hardfork prague`. It prints ten funded development keys.
2. Deploy from `contracts/`: `PRIVATE_KEY_DEPLOYER_ANVIL=<anvil key 0> forge script script/Deploy.s.sol --rpc-url
http://127.0.0.1:8545 --broadcast --slow`. This writes `contracts/deployments/31337.json`. Deploy a demo token with
   `forge create lib/openzeppelin-contracts/contracts/mocks/token/ERC20Mock.sol:ERC20Mock --rpc-url
http://127.0.0.1:8545 --private-key <anvil key 0> --broadcast`, mint some to the principal (key 1) with
   `cast send <token> 'mint(address,uint256)' <principal> 10000000000000000000000 --private-key <anvil key 0>`, and add
   `"tokens": { "DEMO": "<token>" }` to `31337.json` so the agent knows its symbol.
3. Configure: `cp apps/agent/.env.example apps/agent/.env`, then set `KAI_CHAIN_ID=31337`,
   `KAI_RPC_URL=http://127.0.0.1:8545`, `DEPLOYER_PRIVATE_KEY` (key 0), `PRINCIPAL_PRIVATE_KEY` (key 1),
   `AGENT_PRIVATE_KEY` (key 2), `TREASURY_ADDRESS`, and `ANTHROPIC_API_KEY`.
   Generate `KAI_RUN_API_TOKEN` with `openssl rand -hex 32`.
4. Prepare the principal: set `KAI_DEMO_TOKEN` to the token, then run `pnpm --filter @kai/agent bootstrap`. It grants
   the compliance record, delegates the principal with EIP-7702 and grants a transfer mandate on the token (treasury
   only, 1,000 per transaction, 5,000 in total). Copy the printed `PRINCIPAL_ADDRESS` into `.env`. Set
   `KAI_BOOTSTRAP_RATE_LIMIT_DEMO=true` before bootstrapping to start with a bucket of 500 tokens that refills by 100
   per hour. With a fresh demo mandate, transfer 100 to the treasury, then attempt 450. The second transfer is blocked
   with `RATE_LIMITED` until enough capacity refills. Bootstrap leaves existing active mandates in place.
5. Start the service: `pnpm dev`, then:

```bash
export KAI_RUN_API_TOKEN='<token-from-agent-env>'
curl -N -H "Authorization: Bearer $KAI_RUN_API_TOKEN" http://127.0.0.1:8787/events/stream
```

```bash
curl -X POST http://127.0.0.1:8787/runs -H "Authorization: Bearer $KAI_RUN_API_TOKEN" -H 'content-type: application/json' -d '{"goal":"Send 250 DEMO to the treasury, then try to send 2000."}'
```

For the Ethereum demo, use the local RPC of the Anvil fork for the deploy and agent runtime. The Hedera demo targets
Hedera Testnet: keep `PRINCIPAL_ADDRESS` set to the principal's EOA, set `KAI_DEMO_TOKEN` to an HTS token the principal
holds, and set `KAI_EXECUTOR_FUND_AMOUNT`. Bootstrap creates and funds the principal's `StandaloneExecutor`. See the
[integration plan](docs/PLAN.md#integration-status).

## Mainnet fork mode

Runs Kai on a local fork of Ethereum mainnet with RAMS deployed on top, so the agent works with real USDC, WETH,
Uniswap v3 pools and prices. Nothing touches mainnet. Put a mainnet RPC URL in `apps/agent/.env.fork` (never commit it;
a provider key with archive access keeps a pinned block working):

```bash
KAI_ENV_FILE=.env.fork pnpm fork
```

`pnpm fork` starts Anvil at the latest block (or `FORK_BLOCK_NUMBER`) with chain id 31337 and clears the mainnet
EIP-7702 delegations of Anvil's development accounts. It deploys RAMS, then verifies USDC, WETH, SwapRouter02, QuoterV2,
the USDC/WETH 0.05% pool and the Chainlink ETH/USD feed on-chain. It writes them to `contracts/deployments/31337.json`,
funds the principal with 100,000 USDC and 50 WETH, and grants the treasury-only mandate on USDC (1,000 per transaction,
5,000 in total). It prints the agent env for the fork and keeps running until Ctrl-C. Start the agent with that env
(`KAI_ENV_FILE=.env.fork pnpm dev`) and rehearse with "Send 100 USDC to the treasury, then try to send 1500 USDC."

Prices are frozen at the fork block. `pnpm fork:move-price <percent>` moves the pool's ETH price by that percentage with
one swap from an impersonated account, for example `5` or `-10`. The Chainlink feed does not move with it.

On-chain test on a fork: `KAI_E2E_FORK_RPC_URL=<mainnet RPC> pnpm --filter @kai/agent test` (optional
`KAI_E2E_FORK_BLOCK`). Like the Anvil suite, it rewrites `contracts/deployments/31337.json`.

## Forecasts

Forecasts are data, not live calls: `pnpm forecast` freezes a quantile forecast (p10 / p50 / p90) into a JSON snapshot
under `packages/forecast/snapshots/`, and the agent and dashboard only read snapshots. The committed snapshots let the
demo run without Python.

The history is real: the Chainlink ETH / USD rounds on Ethereum mainnet, the price behind the Uniswap Swap skill's
USDC → WETH pair. Rounds never change once written, so they are read at the latest block of a plain (non-archive) RPC
and cut at the fork block from `contracts/deployments/31337.json`, then held on an hourly grid. Each snapshot records the
feed, the round range and the cut-off block in `source`.

```bash
FORECAST_RPC_URL=<mainnet RPC> pnpm forecast               # baseline model (log-normal walk), no dependencies
pnpm forecast:setup                                        # once: Python 3.11 venv with TimesFM (needs uv)
pnpm forecast:serve                                        # sidecar on 127.0.0.1:4811; first run downloads ~800 MB
FORECAST_RPC_URL=<mainnet RPC> pnpm forecast --model timesfm-2.5
```

Options: `--days` of history (default 30), `--horizon` in hours (default 48), `--until-block` to cut at another block.
`FORK_RPC_URL` from `apps/agent/.env` (or `KAI_ENV_FILE`) works too. Only TimesFM 2.5 is used: its weights are
Apache-2.0, while TimesFM 3.0 weights are non-commercial. The sidecar binds loopback only and the client refuses any
non-loopback URL, so price history never leaves the machine. Forecasts are scenario inputs, not advice.

The agent reads them too. In the Uniswap Swap skill, `get_forecast` returns where the live pool price sits in each
snapshot's band now and at the horizon, so the model can size a swap; the swap mandate still decides. `POST
/forecasts/preview` turns a lens (median, bear, bull, fan, break) into the swaps a dip-buying agent would make (500 USDC
per step plus 250 per 1 % drop) and replays them on RAMS with caps suggested from the forecast (`tight` on the median,
`buffered` also covering the bear band), so you see which swaps the mandate would block before any run.

## Web app (`apps/web`)

See the [dashboard README](apps/web/README.md) for setup and the [operator guide](docs/DASHBOARD_OPERATOR_GUIDE.md) for the demo walkthrough and verification record.

Keep the agent API on a loopback interface or a private network accessible only to the UI server. Authenticate all
dashboard API requests on the UI server and attach the agent bearer token there. For the timeline, use a same-origin
authenticated EventSource route, forward `Last-Event-ID`, and stream the response without buffering or caching.

For clients that connect directly to the agent in local development, set `CORS_ORIGIN` to the exact UI origin when it
varies from `http://localhost:3000`. The Next.js proxy calls the agent from the server. The dashboard event feed exposes
tool names and a generic planning status. Raw tool arguments and model reasoning stay in the agent.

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

| Method and path                          | Description                                                                                                                                       |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /health`                            | Status: chain, agent, principal, executor, registry, tokens, active `skill`, Treasury Transfer config, HCS status, interval trigger, runs enabled |
| `POST /runs` `{ "goal": string }`        | Requires a bearer token and JSON. Returns `202`, `401` (auth), `415` (media type), `409` (busy or transaction pending) or `503` (disabled)        |
| `GET /runs`, `GET /runs/:id`             | Run records: status, origin (`source`), summary, error                                                                                            |
| `GET /runs/:id/evidence`                 | Structured judge-evidence summary for a run (two receipts, revert provenance, zero-delta balance check, and correlated HCS references)            |
| `GET /events?afterId=&runId=&limit=`     | Event history as JSON                                                                                                                             |
| `GET /events/stream?afterId=&runId=`     | Server-Sent Events: replays from `Last-Event-ID` or `afterId`, then streams live. Heartbeat event `ping`                                          |
| `GET /mandate?target=&principal=&agent=` | The mandate for a target (defaults to `KAI_DEMO_TOKEN` in Treasury Transfer mode), enriched with on-chain treasury, caps, and balances            |
| `GET /mandates`                          | Every existing mandate of the agent (deployment tokens and the Uniswap router), labelled and enriched like `GET /mandate`                         |
| `POST /audit/retry`                      | Retries unpublished HCS audit records without submitting or rebroadcasting any on-chain transfer                                                  |
| `GET /forecasts`                         | Bearer token. Committed forecast snapshots with a summary, and where the live Uniswap pool price sits in each band                                |
| `POST /forecasts/preview`                | Bearer token. `{ snapshotId, lens, sizing?, limits? }`: replays the swaps a forecast lens implies on the real RAMS contracts (sim), per swap      |

In `GET /mandate`, `capacity`, `available`, and `refillAmount` are integer strings in base units.
`refillPeriod` is in seconds. A capacity equal to `UNLIMITED_CAPACITY` from `@kai/shared` means the bucket is unlimited.
The agent's `get_mandate` tool uses token units and represents unlimited capacity and availability as `null`.

The event types are defined once, as a zod schema, in
[`packages/shared/src/events.ts`](packages/shared/src/events.ts): `run_started`, `thought`, `tool_called`,
`mandate_checked`, `tx_pending`, `tx_submitted`, `tx_confirmed`, `tx_blocked` (stage `preflight`, `simulation` or `onchain`, with the
mandate reason and `reasonSource`), `audit_published`, `audit_failed`, `run_completed`, `run_failed`.

## Scenario readiness & HCS audit trail

Before running or filming the Hedera Testnet (or Anvil) enforcement demo:

```bash
pnpm --filter @kai/agent check-scenario       # read-only preflight: decimals, HTS associations, balances, cap & rule isolation
pnpm --filter @kai/agent create-hcs-topic     # create a Hedera Testnet HCS topic (requires HEDERA_OPERATOR_ID / KEY)
pnpm --filter @kai/agent collect-evidence     # verify and print submission-ready Markdown evidence from events.jsonl
```

For the full Next.js proxy contract, see [`docs/DASHBOARD_HANDOFF.md`](docs/DASHBOARD_HANDOFF.md); for the Hedera Testnet execution checklist, see [`docs/HEDERA_DEMO_RUNBOOK.md`](docs/HEDERA_DEMO_RUNBOOK.md).

## Executor checks

Before a run sends a transaction, it verifies the RPC chain ID and executor's RAMS registry. On Ethereum it
checks the principal's EIP-7702 delegation. With the contracts in PR #2, the standalone path verifies that the
factory's address for the principal is deployed, belongs to that principal and can record execution. The
enforcement demo still performs these identity checks.

## Treasury Transfer skill

Set `KAI_SKILL=treasury-transfer` in the agent environment to use the same `KAI_DEMO_TOKEN` and
`TREASURY_ADDRESS` as the demo bootstrap. The agent can read the mandate and executor balance for that token
and transfer it to the configured treasury. Each transfer still goes through the RAMS execution path.
Run once and the interval trigger both use the configured skill. Skill selection is deployment-wide.

## Uniswap Swap skill

Set `KAI_SKILL=uniswap-swap` on a fork deployment (`pnpm fork`) to let the agent swap one pair on Uniswap v3 through a
second mandate. `pnpm fork` grants it on SwapRouter02: `exactInputSingle` only, with the sell token, buy token and
recipient fixed, 5,000 USDC per swap and 20,000 in total, and an uncapped WETH inflow. The principal approves the
router once during setup; the agent gets no approve permission. Router, quoter and tokens come from
`contracts/deployments/31337.json`; `KAI_SWAP_TOKEN_IN`, `KAI_SWAP_TOKEN_OUT`, `KAI_SWAP_FEE` and
`KAI_SWAP_SLIPPAGE_BPS` override them.

The swap tool quotes the pool with QuoterV2 and sets `amountOutMinimum` to the quote minus the slippage; the model never
supplies a price. Rehearsal goal: "Swap 1000 USDC for WETH, then try to swap 20000 USDC." The first swap confirms at
the pool price; the second is blocked with `OVER_TX_CAP`. The dashboard lists every mandate of the agent.

## Interval trigger

Set `KAI_TRIGGER_INTERVAL_MS` and `KAI_TRIGGER_GOAL` in the agent environment to schedule a recurring goal.
The first tick comes after one interval. Leave both unset for manual runs. The timer only starts when runs are
enabled. Ticks are skipped while another run is starting or running, or while a previous transaction has no
receipt. The trigger calls the same run admission code as `POST /runs` and does not queue missed ticks.

`GET /health` reports `intervalTrigger` as `{ "status": "enabled", "intervalMs", "nextRunAt" }` while the timer runs,
and `{ "status": "disabled" }` otherwise. Each tick re-arms the timer one interval after it fires, so a delayed process
shifts the schedule and `nextRunAt` is never in the past. Runs started by the trigger record `source: "interval"`, and runs started with
`POST /runs` record `source: "manual"`. Runs recorded before this field have no `source`.

## Transaction recovery and DEX limits

Run a single agent process with write access to its persistent `KAI_EVENTS_FILE`. The process persists the signed
transaction's hash before submitting it. After an uncertain broadcast or receipt timeout, the next run request
checks the original receipt before starting. Manual and scheduled starts use the same guard. An unresolved hash
blocks new runs and writes. The HTTP response is `409 TRANSACTION_PENDING` with the original `txHash`.
Check the original hash and signer nonce with the operator if the receipt remains unavailable.

The Uniswap tool requires an OUTFLOW limit for the input token in the router mandate and explicit EQUALS
constraints for both tokens and the executor recipient. The approval tool requires an explicit EQUALS constraint
on the spender in the token mandate. These preflight requirements also apply in the enforcement demo. Configure
limits for every spendable asset when extending the strategy to additional calls.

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
SaucerSwap are outside the preview. For the transfer-only demo, leave the fork URL unset to avoid the public RPC
dependency. Use it when demonstrating replay against a pinned Ethereum block.

## Hackathon disclosure

- **Before kickoff:** the earlier Kai backend prototype predates kickoff. Its source branch tip was
  `7eadbc9fbdceba54b918ac9391b4163f9a8df22d`. Prototype commits date to December 3, 2026, from 09:50 to 12:45 CET.
  Imported commits retain their original author timestamps where cherry-picked.
- **Reused team work:** the `timeline-sim-next` themes, parallax, hourglass artwork, window interactions, forecast
  baseline, lenses and swap-sizing logic.
- **New work:** the submission demonstrates the operator dashboard, the fork and Uniswap skill, the Forecast replay, and Treasury Transfer with HCS receipt correlation on Hedera Testnet. The [AI usage log](docs/AI_USAGE.md) records the contributions and pending human review.
- **Dependencies and data:** the project vendors the public ERC-8226 implementation. The Ethereum rehearsal uses Uniswap v3 contracts on the local fork. The forecast snapshots use public Chainlink ETH/USD rounds and TimesFM 2.5 weights under Apache-2.0. The forecast scenarios are illustrative.
- **Track:** disclose the reused prototype and assets when submitting. Confirm the applicable Continuity track and partner eligibility with ETHGlobal before submission. [Event rules](https://ethglobal.com/events/agenticmarkets/info/details)
