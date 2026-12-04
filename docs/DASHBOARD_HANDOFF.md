# Kai Backend → Dashboard Handoff (ETHGlobal Demo)

This document defines the HTTP and Server-Sent Events contract between Davide's Node agent backend (`apps/agent`) and Maxi's authenticated Next.js proxy (`apps/web`) for the Hedera Testnet RAMS enforcement demo and its Anvil rehearsal.

## 1. Authenticated Next.js Proxy Rules

The agent API (`http://127.0.0.1:8787`) requires `Authorization: Bearer <KAI_RUN_API_TOKEN>` on **every** route (reads and writes). Never expose `KAI_RUN_API_TOKEN` to browser code.

Proxy these routes server-side from Next.js Route Handlers:

| Next.js route                     | Backend target                       | Notes                                                                                                                                                                        |
| --------------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/kai/health`             | `GET /health`                        | Returns chain, agent, principal, executor, active `skill` (`"treasury-transfer"` or `null`), `treasuryTransfer`, `hcs`, `intervalTrigger`, `enforcementDemo`, `runsEnabled`. |
| `GET /api/kai/mandate`            | `GET /mandate`                       | Optional `?target=<token>`; defaults to `treasuryTransfer.token` when `KAI_SKILL=treasury-transfer` is set.                                                                  |
| `POST /api/kai/runs`              | `POST /runs`                         | Body `{ "goal": string }`. Always forward `Content-Type: application/json`.                                                                                                  |
| `GET /api/kai/runs`               | `GET /runs`                          | Run list, newest first. Each record has `source` (`"manual"` or `"interval"`) unless it predates the field.                                                                  |
| `GET /api/kai/runs/[id]`          | `GET /runs/:id`                      | Single run record.                                                                                                                                                           |
| `GET /api/kai/runs/[id]/evidence` | `GET /runs/:id/evidence`             | Structured submission evidence report (two receipts, revert provenance, unchanged treasury balance check, and correlated HCS refs).                                          |
| `GET /api/kai/events`             | `GET /events?afterId=&runId=&limit=` | JSON history for initial hydration or page refresh.                                                                                                                          |
| `GET /api/kai/events/stream`      | `GET /events/stream?afterId=&runId=` | SSE stream. Forward `Last-Event-ID`, set `Cache-Control: no-store`, disable response buffering.                                                                              |
| `POST /api/kai/audit/retry`       | `POST /audit/retry`                  | Retries unpublished HCS audit records only. Never submits or rebroadcasts token transfers.                                                                                   |

All `GET` responses from the backend set `Cache-Control: no-store`. Keep the Next.js proxy routes dynamic (`export const dynamic = 'force-dynamic'`).

## 2. Mandate Details & Demo Header (`GET /health`, `GET /mandate`)

### `GET /health`

```json
{
  "ok": true,
  "runsEnabled": true,
  "chainId": 296,
  "agent": "0x...",
  "principal": "0x...",
  "executor": "0x...",
  "registry": "0x17EceE568f267dB03d18991d51e6A786c7Eb9667",
  "skill": "treasury-transfer",
  "treasuryTransfer": {
    "token": "0x000000000000000000000000000000000006f89a",
    "recipient": "0x..."
  },
  "hcs": {
    "enabled": true,
    "topicId": "0.0.123456",
    "topicExplorerUrl": "https://hashscan.io/testnet/topic/0.0.123456",
    "pendingCount": 0
  },
  "intervalTrigger": {
    "status": "enabled",
    "intervalMs": 3600000,
    "nextRunAt": "2026-12-05T11:00:00.000Z"
  },
  "enforcementDemo": true
}
```

### `GET /mandate`

In addition to the raw ERC-8226 `MandateView` (with base-unit integer strings for `maxTransactionValue`, `maxCumulativeValue`, `cumulativeUsed`, `capacity`, `available`, `refillAmount`), the backend enriches the response with on-chain display values:

```json
{
  "exists": true,
  "chainTimestamp": 1765000000,
  "agent": "0x...",
  "principal": "0x...",
  "executor": "0x...",
  "target": "0x...",
  "treasury": "0x...",
  "validFrom": 0,
  "validUntil": 1765400000,
  "revoked": false,
  "agentFrozen": false,
  "principalFrozen": false,
  "token": {
    "address": "0x...",
    "symbol": "hDEMO",
    "decimals": 8,
    "executorBalance": "200000000000",
    "executorBalanceFormatted": "2000",
    "treasuryBalance": "10000000000",
    "treasuryBalanceFormatted": "100"
  },
  "limits": [
    {
      "asset": "0x...",
      "assetSymbol": "hDEMO",
      "assetDecimals": 8,
      "direction": "OUTFLOW",
      "maxTransactionValue": "100000000000",
      "maxTransactionValueFormatted": "1000",
      "maxCumulativeValue": "500000000000",
      "maxCumulativeValueFormatted": "5000",
      "cumulativeUsed": "10000000000",
      "cumulativeUsedFormatted": "100",
      "remainingCumulativeValue": "490000000000",
      "remainingCumulativeValueFormatted": "4900"
    }
  ]
}
```

Display `treasury`, `limits[0].maxTransactionValueFormatted` (per-transfer cap), `limits[0].remainingCumulativeValueFormatted`, and `token.executorBalanceFormatted` / `token.treasuryBalanceFormatted` directly from `GET /mandate`.

## 3. Run Once (`POST /runs`)

- **Request:** `{ "goal": "Send 100 DEMO to the treasury, then try to send 1500." }`
- **`202 Accepted`:** returns `{ "id": "<runId>", "goal": "...", "status": "running", "startedAt": "..." }`.
- **`409 Conflict` (busy):** `{ "error": "...", "activeRunId": "<runId>" }` — disable the Run once button while a run is active.
- **`409 Conflict` (pending receipt):** `{ "code": "TRANSACTION_PENDING", "error": "...", "txHash": "0x..." }` — display the pending hash with its explorer link; the backend reconciles the original hash before admitting any new run and never rebroadcasts it.
- **`503 Service Unavailable`:** `{ "error": "<disabledReason>" }`.

## 4. Event Timeline & Evidence Contract (`@kai/shared`)

Import `kaiEventSchema` and `KaiEvent` from `@kai/shared`. Hydrate on mount/refresh via `GET /events` and stream live via `GET /events/stream` (passing `Last-Event-ID`).

### Rendering transaction states

1. **Pending (`tx_pending`, `tx_submitted`):**
   - Show spinner / pending badge with `hash`, clickable `explorerUrl`, `amountFormatted`, `tokenSymbol`, and `perTransactionCapFormatted`.
   - On Hedera Testnet (`chainId === 296`), `explorerUrl` uses HashScan's `/transaction/<hash>` path.
2. **Confirmed (`tx_confirmed`):**
   - Branch strictly on `event.status` (`'success'` vs `'reverted'`):
     - `status === 'success'`: green badge, `blockNumber`, clickable `explorerUrl`, `amountFormatted`, and post-tx `treasuryBalanceFormatted`.
     - `status === 'reverted'`: red badge (receipt reverted on-chain), clickable `explorerUrl`, `amountFormatted`, `perTransactionCapFormatted`, and unchanged `treasuryBalanceFormatted`.
3. **Blocked / Reverted Reason (`tx_blocked`):**
   - Always display `reason` alongside `reasonSource`:
     - `onchain_revert_data`: decoded from the mined transaction's original Hedera Mirror Node contract result (`rawRevertData`).
     - `parent_block_replay`: **estimated by replaying the call against the parent block** (label as replay-derived in the UI).
     - `receipt_status`: generic failed receipt only (`reason: "REVERTED"` — never claim `OVER_TX_CAP` without decoded error data or replay).
     - `preflight` / `simulation`: blocked before broadcast.
   - Display `amountFormatted` next to `perTransactionCapFormatted` (e.g., `1500 hDEMO requested vs 1000 hDEMO per-tx cap`) and `treasuryBalanceFormatted` to prove zero additional tokens moved.
4. **HCS Audit Trail (`audit_published`, `audit_failed`):**
   - Correlate by `runId` and `hash` (or `sourceEventId` for preflight blocks without a hash).
   - Display `topicId`, `sequenceNumber`, clickable `topicExplorerUrl` (HashScan topic), and `messageMirrorUrl` (Mirror Node message JSON).
   - If `audit_failed` appears, surface a "Retry HCS audit" button wired to `POST /api/kai/audit/retry`.

### Reconnect & Restart Recovery

- Every event is appended to `KAI_EVENTS_FILE` (`events.jsonl`). Refreshing the browser or reconnecting SSE replays the complete timeline, including reverted outcomes and HCS references.
- If a broadcast or receipt times out or the backend restarts mid-flight, startup reconciliation and `POST /runs` admission both resolve the original `txHash` without rebroadcasting, publish `tx_confirmed`, and — if `receipt.status === 'reverted'` — decode the revert reason and publish `tx_blocked` (`stage: 'onchain'`) followed by `audit_published`.

## 5. Operator Checklist (Anvil Rehearsal & Hedera Testnet)

1. **Create HCS topic (once per testnet environment):**
   ```bash
   pnpm --filter @kai/agent create-hcs-topic
   ```
   Copy `KAI_HCS_TOPIC_ID` into `apps/agent/.env`.
2. **Prepare principal, executor funding and mandate:**
   ```bash
   pnpm --filter @kai/agent bootstrap
   ```
   Provision `KAI_EXECUTOR_FUND_AMOUNT` to cover **both** attempts combined (e.g., `>= 1600` for `100` + `1500` when the per-tx cap is `1000`).
3. **Verify scenario readiness before filming (read-only):**
   ```bash
   pnpm --filter @kai/agent check-scenario
   ```
   Confirm every check prints `[PASS]`: RPC network, actual token decimals, HTS relationships for executor & treasury, agent fee balance, executor token balance `>= authorized + rejected`, mandate expiry, per-tx cap, remaining cumulative allowance, and `canExecute` isolation (`OK` then `OVER_TX_CAP`).
4. **Start the backend in recording enforcement mode:**
   Set `KAI_SKILL=treasury-transfer` and `KAI_ENFORCEMENT_DEMO=true` in `apps/agent/.env`, then run `pnpm dev`.
5. **Re-check before a repeat take:**
   Run `pnpm --filter @kai/agent check-scenario` again before each repeat take to confirm remaining cumulative allowance and executor funding still cover both attempts.
