# AI usage disclosure

ETHGlobal asks teams to say where AI tools were used and to include the specs, prompts and plans behind the work.
Keep this file current: add a row whenever AI writes or substantially edits a part of the repository.

## Tools

| Tool                          | Used for                                                                                  |
| ----------------------------- | ----------------------------------------------------------------------------------------- |
| Claude Code (Claude Opus 5.5) | Planning, repository scaffolding, TypeScript and Solidity code, tests, documentation      |
| Codex                         | Run API authentication and CORS, token bucket reporting and demo tests                    |
| Antigravity                   | KaiVault ABI, payable execution, Hedera vault bootstrap path, unit tests and plan updates |
| Claude (Anthropic API)        | Runtime: the Kai agent itself plans and calls tools with Claude (`apps/agent/src/agent/`) |

## Log

| Date       | Area                       | What AI did                                                                                                                                                                                                                                                                                                                              | Human review        |
| ---------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| 2026-12-03 | Whole repository           | Scaffolded the monorepo, vendored the public ERC-8226 reference implementation, wrote `KaiToken`, the deploy script and `KaiStack.t.sol`, the shared package, the agent service (config, chain clients, mandate reader, execution pipeline, event bus, SSE API, Claude tool runner, bootstrap), unit tests and the anvil end-to-end test | Davide Pizzo        |
| 2026-12-03 | Agent API and mandate demo | Added run authentication, exact-origin CORS, token bucket reporting, an opt-in demo bucket, and integration tests based on Roberto’s findings                                                                                                                                                                                            | Pending team review |
| 2026-12-03 | RAMS transfer preview      | Implemented the goal-first local replay, protected HTTP endpoint, tests and integration notes based on the team flow                                                                                                                                                                                                                     | Pending team review |
| 2026-12-03 | Repository migration       | Codex ported the earlier backend, documented its provenance, and guarded the preview until its Foundry script is present                                                                                                                                                                                                                 | Pending team review |
| 2026-12-03 | Chain architecture         | Codex incorporated the team discussion and verified the documented Hedera EIP-7702 status.                                                                                                                                                                                                                                               | Pending team review |
| 2026-12-03 | Hedera KaiVault support    | Added `kaiVaultAbi`, EIP-7702 chain detection, `executePayable` and vault revert decoding, the `KaiVault` bootstrap path (HTS association, fee limits and `ownerCall` mandate grant), unit tests and plan updates based on Roberto's Hedera fork spike                                                                                   | Pending team review |
| 2026-12-03 | PR #1 review hardening     | Hardened JSONL event loading, sanitized event pagination and 500 error responses, rejected zero transfer/swap amounts and same-token swaps, and rehydrated `RunManager` from persisted events based on Maxi's review                                                                                                                     | Pending team review |
| 2026-12-04 | Stacked RAMS integration   | Codex adapted the earlier transfer replay fixture to Thamer's RAMS sources, configured the Ethereum preview fork, and added runtime executor checks and regression tests for EIP-7702 and the factory's standalone executor.                                                                                                             | Pending team review |
| 2026-12-04 | Roberto's backend review   | Codex fixed unlimited mandate rendering and bootstrap chain time, added regression tests and sanitized preview diagnostics, and documented private API access.                                                                                                                                                                           | Pending team review |
| 2026-12-04 | Maxi's backend review      | Codex added persistent pending transaction tracking and receipt reconciliation, authenticated API reads with filtered events, and enforced swap and approval mandate checks. Added regression tests.                                                                                                                                     | Pending team review |
| 2026-12-04 | Run admission              | Codex added a shared pending-transaction guard for manual and scheduled starts, reused receipt recovery, and tested blocking, recovery, and concurrent start attempts.                                                                                                                                                                   | Pending team review |
| 2026-12-04 | Interval trigger           | Codex added opt-in interval runs over the existing admission guard and tested contention with Run once, pending receipts, and shutdown.                                                                                                                                                                                                  | Pending team review |
| 2026-12-04 | Treasury Transfer skill    | Codex added runtime skill configuration and prompt context, reused existing tools with token and recipient checks, and exercised the RAMS transfer path on Anvil.                                                                                                                                                                        | Pending team review |

| 2026-12-04 | Kai dashboard UI | Codex adapted the theme definitions, theme switcher, parallax backdrop, scene styles, and hourglass art from the pre-existing internal `timeline-sim-next` prototype. The Kai dashboard shell and read-only console were added in this repository. | Pending team review |

| 2026-12-04 | Kai dashboard scaffold and proxy | Codex scaffolded the Next.js app, integrated Better Auth and server-side agent reads, and added the import, auth-boundary, and expiry review fixes and tests. | Pending team review |

| 2026-12-04 | Kai run execution dashboard | Codex connected the authenticated run and event routes, added the Run once form and recoverable timeline, wrote replay regression tests, and verified the flow on Anvil with a deterministic local model fixture. | Pending team review |

| 2026-12-04 | Kai mandate builder | Codex added contract ABI inspection, ERC-20 transfer constraints and caps, principal-wallet grant review, and encoding regression tests. | Pending team review |

| 2026-12-04 | Kai skill templates | Codex connected a Treasury Transfer goal template to the deployment’s configured mandate and skill, and tested validation for the template. | Pending team review |

| 2026-12-04 | Kai HCS run evidence | Codex connected the authenticated evidence endpoint, rendered live HCS messages, and checked evidence against the selected run’s receipts and audit events. | Pending team review |

| 2026-12-04 | Kai autonomous trigger dashboard | Codex added read-only schedule and run-origin presentation, and documented the Anvil rehearsal and the required agent API status fields. | Pending team review |

| 2026-12-04 | Kai dashboard windows | Codex adapted the existing timeline simulator’s window interactions, including pointer and keyboard movement, folding, dock restoration, and responsive stacking. | Pending team review |

| 2026-12-04 | Kai Dojo and demo handoff | Codex added scoped cartwheel animation for the existing Dojo robots and wrote the English operator guide and verification record. | Pending team review |

| 2026-12-05 | Interval trigger status | Claude Code added the run origin to run records and `run_started` events, reported the interval trigger schedule on `GET /health`, and wrote the tests and API docs. | Pending team review |

| 2026-12-05 | Ethereum fork and Uniswap Swap | Claude Code implemented the local Ethereum mainnet fork, Uniswap swap skill and router mandate, with fork integration coverage. | Pending team review |
| 2026-12-05 | Forecast and dashboard replay | Claude Code added the Chainlink snapshots, TimesFM 2.5 sidecar, forecast tool, RAMS scenario replay and Forecast window. | Pending team review |
| 2026-12-05 | Submission demo | Codex reviewed the branch and draft, fixed the forecast marker and fork compatibility, captured the dashboard on the local fork, checked Hedera's public receipts and HCS messages, and assembled the visual cut, slides and voiceover guide. ImageGen created the slide cover. | Pending team review |

## Inputs

- The plan the team agreed: [`docs/PLAN.md`](PLAN.md).
- The public [ERC-8226 specification and reference implementation](https://eips.ethereum.org/EIPS/eip-8226).
- The agent's system prompt is in [`apps/agent/src/agent/prompt.ts`](../apps/agent/src/agent/prompt.ts).
