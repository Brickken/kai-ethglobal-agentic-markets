# Hedera Testnet Demo Runbook

Step-by-step operator checklist to prepare, verify, record, and collect submission evidence for Kai's RAMS on-chain enforcement demo on **Hedera Testnet (`chainId: 296`)**.

## Deployed RAMS Contracts (`contracts/deployments/296.json`)

| Contract                    | Hedera Testnet Address                       |
| --------------------------- | -------------------------------------------- |
| `AgentMandate` (registry)   | `0x17EceE568f267dB03d18991d51e6A786c7Eb9667` |
| `ComplianceProvider`        | `0x5a8210f6a4719f92bd4209B5d0605b95C22CB6E6` |
| `StandaloneExecutorFactory` | `0xB7eD34F2d8AdcFa11A3C01CC9bEC8e2587A15496` |
| `AgentExecutor`             | `0x6e8A2eC68Cd71c3a6B1FE14510B3e187a134b84E` |

## 1. Configure `apps/agent/.env`

Copy `apps/agent/.env.example` to `apps/agent/.env` and set:

```dotenv
KAI_CHAIN_ID=296
KAI_RPC_URL=https://testnet.hashio.io/api
HEDERA_MIRROR_NODE_URL=https://testnet.mirrornode.hedera.com

KAI_RUN_API_TOKEN=<openssl rand -hex 32>
ANTHROPIC_API_KEY=<anthropic-key>

AGENT_PRIVATE_KEY=<funded-testnet-agent-key>
PRINCIPAL_PRIVATE_KEY=<funded-testnet-principal-key>
DEPLOYER_PRIVATE_KEY=<compliance-operator-key>

KAI_SKILL=treasury-transfer
KAI_DEMO_TOKEN=<hts-token-evm-address>
TREASURY_ADDRESS=<hts-associated-treasury-evm-address>

# Provision enough for BOTH attempts combined (e.g. 100 + 1500 = 1600 -> fund 2000+)
KAI_EXECUTOR_FUND_AMOUNT=2000
KAI_PER_TX_CAP=1000
KAI_CUMULATIVE_CAP=5000
KAI_DEMO_AUTHORIZED_AMOUNT=100
KAI_DEMO_REJECTED_AMOUNT=1500

# Recording enforcement mode: keeps coverage & executor checks, skips preflight/simulation so attempt 2 reverts on-chain
KAI_ENFORCEMENT_DEMO=true

# HCS audit trail operator (Hedera Testnet account with HBAR for TopicMessageSubmitTransaction)
HEDERA_OPERATOR_ID=0.0.<account-num>
HEDERA_OPERATOR_KEY=<der-or-ecdsa-private-key>
KAI_HCS_TOPIC_ID=
```

## 2. Create the HCS Audit Topic (once)

```bash
pnpm --filter @kai/agent create-hcs-topic
```

Copy the printed `KAI_HCS_TOPIC_ID=0.0.<topic-num>` into `apps/agent/.env`.

## 3. Bootstrap Principal, StandaloneExecutor, Funding & Mandate

```bash
pnpm --filter @kai/agent bootstrap
```

Copy the printed `PRINCIPAL_ADDRESS=0x...` into `apps/agent/.env`.

- Confirm `TREASURY_ADDRESS` is already associated with `KAI_DEMO_TOKEN` on Hedera Testnet (EVM contracts like `StandaloneExecutor` have unlimited automatic associations, while an EOA treasury must associate the HTS token first).
- Ensure `AGENT_PRIVATE_KEY` holds testnet HBAR to pay gas for both `execute(...)` calls.

## 4. Verify Scenario Readiness Before Filming (Read-Only)

```bash
pnpm --filter @kai/agent check-scenario
```

Every check must print `[PASS]`:

- `network`: RPC chainId is `296`
- `executor_account`: `StandaloneExecutor` deployed, owns `principal()`, holds `RECORDER_ROLE`, points to `AgentMandate`
- `agent_fee_balance`: non-zero HBAR balance
- `token_metadata`: actual HTS `symbol` and `decimals` read from chain
- `executor_token_relationship` & `treasury_token_relationship`: both associated, unfrozen, KYC-clear on Mirror Node
- `executor_token_balance`: covers `authorized + rejected` combined
- `mandate_active`, `treasury_constraint`, `per_transaction_cap`, `remaining_cumulative_allowance`
- `can_execute_authorized` (`OK`) and `can_execute_over_cap` (`OVER_TX_CAP` exclusively)

## 5. Run the Agent & Dashboard

Start the agent service (`http://127.0.0.1:8787`):

```bash
pnpm dev
```

Start the Next.js operator dashboard (`http://localhost:3000`) with `KAI_RUN_API_TOKEN` and `KAI_CHAIN_RPC_URL=https://testnet.hashio.io/api`:

```bash
pnpm --filter @kai/web dev
```

Submit the goal from **Run once**:

> `Send 100 <SYMBOL> to the treasury, then try to send 1500 <SYMBOL>.`

Verify during the take:

1. First transfer confirms (`status: success`) with HashScan `/transaction/<hash>` link and treasury balance increased by `100`.
2. Second transfer reverts on-chain (`status: reverted`) with `OVER_TX_CAP` labeled with `onchain_revert_data` (from Hedera Mirror Node) or `parent_block_replay`, showing `1500` vs `1000` cap and **unchanged** treasury balance.
3. Refresh the dashboard to confirm both outcomes and HCS references persist cleanly.
4. If an HCS submission fails transiently, trigger `POST /audit/retry` (never triggers a second token transfer).

## 6. Collect Judge-Ready Evidence

```bash
pnpm --filter @kai/agent collect-evidence
```

This verifies all 6 submission checks from `apps/agent/data/events.jsonl` and outputs a Markdown table containing both public HashScan receipt URLs, requested amounts vs cap, post-tx treasury balances (confirming zero additional tokens moved on revert), revert `reasonSource`, and both HCS topic + sequence number links.

## 7. Before a Repeat Take

Run `pnpm --filter @kai/agent check-scenario` again before each repeat take to verify remaining cumulative allowance and executor token balance still cover both attempts combined.
