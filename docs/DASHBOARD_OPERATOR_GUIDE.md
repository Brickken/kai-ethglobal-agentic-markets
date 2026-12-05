# Kai dashboard operator guide

Kai gives an agent permission to perform a defined action within an operator’s limits. The principal grants the
permission in the RAMS registry. The agent plans the action and sends it through
`execute(address target, bytes data)`. RAMS checks the contract, function, arguments and spending limits.
The dashboard shows the run, its transaction outcome and any HCS audit message.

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

## Run the Anvil demo

1. Follow [Run it locally on Anvil](../README.md#run-it-locally-on-anvil) to deploy the contracts and demo
   token and bootstrap the principal. Use a fresh Anvil deployment for a repeatable opening balance.
   Configure `KAI_SKILL=treasury-transfer`, `KAI_DEMO_TOKEN` and `TREASURY_ADDRESS` in the agent.
2. Follow the [dashboard README](../apps/web/README.md) to start Next.js, configure operator sign-in and
   connect it to the private agent API. Sign in with an allowed GitHub account. Confirm that **Overview**
   shows Anvil (`31337`) and that **Mandate** shows the configured token and the standard 1,000-token cap.
3. Deploy a second ERC-20 for the mandate builder. In **Build a mandate**, enter its address, inspect the
   contract and select **Allow ERC-20 transfer**. For other contracts you can supply an ABI to inspect their
   functions. The grant path currently supports ERC-20 `transfer(address,uint256)`.
4. Enter the allowed recipient, a per-transaction cap, a cumulative cap and a validity period. Review the
   chain, principal, agent, contract and limits. Switch the injected wallet to the deployment’s chain and
   principal, then grant and wait for confirmation. The builder uses the existing reference mandate as the
   source of the principal’s compliance profile. The original demo token remains the Treasury Transfer target.
5. In **Terminal**, select the Treasury Transfer template and enter an amount to prepare a goal. To rehearse
   the two outcomes, use **Use Anvil rehearsal goal**, then press **Run once**. The expected result is a
   100-token transfer through the executor and a 1,500-token attempt blocked by `OVER_TX_CAP`. In standard
   Anvil mode the oversized attempt is blocked before broadcast, so it has a reason and no transaction hash.
6. In **Timeline**, open the run and record the confirmed hash. Reload the page with the run selected. Verify
   that the original receipt is visible once and the treasury gained exactly 100 tokens. The evidence view
   reports an incomplete record in this rehearsal when the run has no mined revert or HCS publications.
7. For scheduled runs, set `KAI_TRIGGER_INTERVAL_MS` and `KAI_TRIGGER_GOAL` in the agent and restart it using
   the same `KAI_EVENTS_FILE`. Leave the dashboard open. After the interval, a new run should appear without
   pressing **Run once**. Stop the agent at the end of the rehearsal.

## Architecture

| Layer                           | Responsibility                                                                                                                                                                     |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Next.js dashboard**           | Better Auth checks GitHub operator access. Same-origin Route Handlers relay only the supported reads, run submission and event stream. The agent bearer token stays on the server. |
| **Dashboard layout and motion** | The layout module stores positions and visibility. Window components handle input and focus. Scoped GSAP timelines handle decorative motion and clean up on theme changes.         |
| **Mandate builder**             | ABI parsing and rule encoding are separate from wallet I/O. The wallet verifies chain and principal, simulates the grant and waits for the receipt.                                |
| **Node agent**                  | Runs the configured skill from a manual goal or an interval. Both entry points share admission control and pending transaction recovery.                                           |
| **RAMS and executor**           | Enforce allowed targets, function selectors, argument constraints and caps on-chain.                                                                                               |
| **HCS**                         | Publishes on-chain outcomes asynchronously. The dashboard reads audit messages and links them to the selected run.                                                                 |

## Verification record · December 4, 2026

The rehearsal used the production Next.js build and real Hono, Anvil and RAMS contracts. GitHub OAuth,
the injected wallet interface and the model response used deterministic local fixtures. The agent was tested
at backend PR #8 commit `b57a9a6`.

| Step                                  | Result                                                                                                                                                                                                                                              |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Open authenticated routes             | Signed-out reads returned 401, a signed-in non-operator received 403, and a cross-origin run submission was rejected. The allowed operator could read chain state, submit goals and connect to events.                                              |
| Grant a second mandate                | The wrong signer was rejected. The principal confirmed a separate ERC-20 grant. Both mandates were readable on-chain. The new mandate returned a 10-token per-transaction cap and 100-token cumulative allowance.                                   |
| Prepare and execute Treasury Transfer | The template used the configured token and treasury. The 100-token transaction passed through the executor. The 1,500-token attempt returned `OVER_TX_CAP` before broadcast. The treasury increased by exactly 100 tokens.                          |
| Restore live activity                 | Held the original receipt pending, mined it, then reloaded the selected run. The same receipt returned once. After a later agent restart the dashboard reconnected, showed the interval run and preserved the original run and receipt.             |
| Read audit and evidence               | The authenticated PR #8 evidence endpoint returned the confirmed Anvil hash and an incomplete report. Frontend regression tests rejected an unrelated revert receipt. Backend integration tests exercised a mined revert with a test HCS publisher. |
| Move and restore windows              | Drag, keyboard movement, folding, closing, dock restoration, reset and refresh persistence passed in Chromium. A folded terminal kept its draft. The 390 px mobile layout fit without horizontal overflow and completed Run once.                   |

Chromium measured one full 360° Dojo cartwheel. Switching to reduced motion stopped both fighters, and switching to Neon Coast removed them from the scene.

CI-style checks used `pnpm --filter @kai/web build`, `pnpm --filter @kai/web lint`,
`pnpm --filter @kai/web test`, `KAI_E2E=1 pnpm --filter @kai/agent test` and `forge test`.
The counts were 51 dashboard tests, 87 agent tests including the Anvil suite, and 5 Solidity tests.

## Remaining live-demo checks

- **Hedera/HCS.** Use a funded, eligible principal, an active mandate, an executor and a configured HCS topic.
  Verify both mined receipts and their individual HCS messages in HashScan and Mirror Node. Fix the
  [receipt correlation issue in backend PR #8](https://github.com/Brickken/kai-ethglobal-agentic-markets/pull/8)
  before treating its report as submission evidence.
- **Uniswap.** The template stays disabled while the live quote and RAMS-authorized swap flow are verified.
  The current template builds Treasury Transfer goals for the deployment-wide skill.
- **Trigger controls.** Interval execution works through the agent’s environment configuration. The dashboard
  needs live API metadata for schedule status and run origin, and an authenticated API to change the schedule.
