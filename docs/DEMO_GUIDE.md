# Kai demo guide

[Visual cut (3:21, 1600 × 900)](demo/kai-ethglobal-demo.mp4) · [Slides](demo/kai-ethglobal-slides.pdf) · [English voiceover](demo/VOICEOVER.md)

The video pairs two runs. First, the dashboard replays an ETH/USD forecast scenario and runs one Uniswap goal on a local Ethereum mainnet fork. Then it walks through the team's public Treasury Transfer receipts and HCS messages on Hedera Testnet. The Uniswap recording uses a scripted model fixture. The swap and mandate checks use the contracts on the fork.

## Run the Ethereum demo

1. Install Node.js 22, pnpm and a version of Foundry with Prague support. From the repository root, run `git submodule update --init --recursive` and `pnpm install --frozen-lockfile`.
2. Put `FORK_RPC_URL` in the ignored `apps/agent/.env.fork`. Run `KAI_ENV_FILE=.env.fork pnpm fork` in its own terminal. Leave Anvil running after `Fork ready`. A pinned block requires a provider that serves historical state for that block. The public RPC used for QA accepted a fresh fork and rejected archive reads at the snapshot block.
3. Set the agent's loopback RPC, chain ID, principal and local development signer from the fork output. Set `KAI_SKILL=uniswap-swap`, a shared `KAI_RUN_API_TOKEN` for the agent and dashboard, and your `ANTHROPIC_API_KEY` for a live model run. Start the agent with `KAI_ENV_FILE=.env.fork pnpm dev`.
4. Configure `apps/web/.env.local` using the [dashboard README](../apps/web/README.md), including operator GitHub access. Set `KAI_CHAIN_RPC_URL` to the loopback fork RPC. Start the dashboard with `pnpm --filter @kai/web dev` and sign in as an allowed operator.
5. In **Overview**, check that the network is Anvil (`31337`) and the skill is **Uniswap Swap**. In **Mandate**, open the **Uniswap v3 SwapRouter02** section and check the **5,000 USDC** per-swap cap and **20,000 USDC** opening allowance. The USDC transfer mandate appears in a separate section.

### Forecast replay and swap

1. Maximize **Forecast**, select **TimesFM 2.5**, **Break**, and **Tight**, then click **Replay on RAMS**. The forecast comes from a committed snapshot of Chainlink ETH/USD data. The pool marker is meaningful when the fork clock falls inside that snapshot's horizon.
2. Open **Swap table** and pause on `OVER_TX_CAP`. Forge runs a separate RAMS simulation with a fixture token and the selected scenario caps. The replay models USDC outflows to the router. Run once uses the Uniswap route and its own router mandate. The recorded Tight scenario used **600 USDC** per simulated outflow and **15,600 USDC** cumulative.
3. In **Terminal**, choose **Use Anvil rehearsal goal**, then **Run once**. The goal asks for **1,000 USDC to WETH** followed by an attempt at **20,000 USDC**. Open **History & live timeline** to see `get_forecast`, the confirmed swap hash, and the second attempt's `OVER_TX_CAP` preflight verdict. The agent stops the second attempt before broadcast and records its preflight verdict in the timeline.

Restart the fork and agent between takes to reset balances and mandate allowance. For an optional new snapshot at the fork block, run `KAI_ENV_FILE=.env.fork pnpm forecast --until-block <fork-block>`. The TimesFM sidecar is optional for generating a new model snapshot. Follow the [forecast setup instructions](../README.md#forecasts) and restart the agent after changing snapshots.

## Verify the Hedera Testnet flow

The team's run used KUSD (`0.0.11748323`, six decimals) with a 1,000 KUSD per-transfer cap on its prepared `StandaloneExecutor`.

| Attempt    | Result                                                                                                                                                                     | Treasury balance after the attempt |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------: |
| 100 KUSD   | [Confirmed transaction](https://hashscan.io/testnet/transaction/0xd86d4a2c734747940ebc2e22e1795abfa79d8329d8243b7d63ad2b7550a14e96)                                        |                           100 KUSD |
| 1,500 KUSD | [On-chain revert](https://hashscan.io/testnet/transaction/0xf9a6af4ab823b1b258a937fb6b71184de6521eb298fb20187112c65351ec3d09), `OVER_TX_CAP` from the contract revert data |                           100 KUSD |

[HCS topic `0.0.11748361`](https://hashscan.io/testnet/topic/0.0.11748361) contains message **#1** for the execution and **#2** for the revert. Both payloads match the receipt hashes and amounts.

For a new take, use the team's prepared principal and testnet configuration. Keep `apps/agent/.env.hedera` in the approved secret-sharing channel and set your own `ANTHROPIC_API_KEY` locally. Run the preflight with `KAI_ENV_FILE=.env.hedera pnpm --filter @kai/agent check-scenario`. Start the service in Treasury Transfer mode, run the goal once, and verify the new receipts and HCS message sequence numbers using the [Hedera runbook](HEDERA_DEMO_RUNBOOK.md). The preflight checks whether the existing executor balance and remaining mandate allow the next take. The deployer key is only needed for privileged setup, which the team has already completed for this demo principal.

## Verification record

| Scope                                  | Recorded result                                                                                                                                                                                                                   |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ethereum fork, block `26565195`        | Dashboard recorded `get_forecast`, a [local receipt hash](demo/EVIDENCE.json) for the confirmed 1,000 USDC swap and `OVER_TX_CAP` before broadcast for 20,000 USDC. The model and operator sign-in used local fixtures.           |
| TimesFM 2.5 snapshot, block `26563968` | The Break lens with Tight caps produced 8 simulated executions and 16 simulated blocks under Forge and RAMS.                                                                                                                      |
| Hedera Testnet                         | The team ran `collect-evidence` and reported that all six checks passed. Both contract results and both HCS messages were independently checked against Hedera Mirror Node. The video uses public receipt evidence from this run. |
| Code checks                            | Workspace typecheck, unit tests, web lint and the web production build passed. Four fork integration tests passed with Prague enabled.                                                                                            |

A live Anthropic rerun of the Ethereum dashboard goal is pending. The visual cut pairs the actual dashboard footage from the fixture-backed run with independently verified Hedera receipts. Record team narration over this cut before submission. [ETHGlobal demo requirements](https://ethglobal.com/events/agenticmarkets/info/details)
